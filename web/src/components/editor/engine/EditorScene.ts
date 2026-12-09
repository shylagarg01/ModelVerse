import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { PerformanceManager, type PerformanceMetrics } from "./PerformanceManager";
import { ResourceManager } from "./ResourceManager";
import type { PerformanceProfileId, ViewportBackground } from "./types";

export interface EditorSceneCallbacks {
  onFrameMetrics?: (metrics: PerformanceMetrics) => void;
}

/**
 * Manages the core Three.js scene, camera, WebGLRenderer, OrbitControls,
 * demand-based render loop, and safe model replacement/cleanup.
 */
export class EditorScene {
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: THREE.WebGLRenderer;
  readonly controls: OrbitControls;
  readonly gridHelper: THREE.GridHelper;
  readonly shadowPlane: THREE.Mesh;
  readonly resourceManager = new ResourceManager();
  readonly performanceManager: PerformanceManager;

  private container: HTMLElement;
  private currentModel: THREE.Group | null = null;
  private resizeObserver: ResizeObserver;
  private rafId: number | null = null;
  private needsRender = true;
  private isControlsActive = false;
  private isTransformDragging = false;
  private isAnimating = false;
  private lastRenderTime = 0;
  private callbacks: EditorSceneCallbacks;
  private managedLights: THREE.Light[] = [];

  private readonly onVisibilityChange = () => {
    if (!document.hidden) {
      this.requestRender();
    }
  };

  constructor(
    container: HTMLElement,
    initialProfile: PerformanceProfileId = "balanced",
    callbacks: EditorSceneCallbacks = {}
  ) {
    this.container = container;
    this.callbacks = callbacks;
    this.performanceManager = new PerformanceManager(initialProfile);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color("#F5F6F0");

    const width = Math.max(container.clientWidth, 1);
    const height = Math.max(container.clientHeight, 1);

    this.camera = new THREE.PerspectiveCamera(45, width / height, 0.05, 1000);
    this.camera.position.set(4, 3, 5);

    this.renderer = new THREE.WebGLRenderer({
      antialias: initialProfile !== "economy",
      alpha: false,
      powerPreference: initialProfile === "economy" ? "low-power" : "high-performance",
      preserveDrawingBuffer: false,
    });
    this.renderer.setSize(width, height);
    this.performanceManager.applyToRenderer(this.renderer, []);

    container.innerHTML = "";
    container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.07;
    this.controls.maxDistance = 60;
    this.controls.minDistance = 0.25;

    this.controls.addEventListener("start", () => {
      this.isControlsActive = true;
      this.requestRender();
    });
    this.controls.addEventListener("change", () => {
      this.requestRender();
    });
    this.controls.addEventListener("end", () => {
      this.isControlsActive = false;
      this.requestRender();
    });

    // Ground grid
    this.gridHelper = new THREE.GridHelper(16, 16, 0x547a24, 0xe1e5d9);
    this.gridHelper.position.y = 0;
    this.scene.add(this.gridHelper);

    // Ground shadow receiver plane
    const planeGeo = new THREE.PlaneGeometry(24, 24);
    const planeMat = new THREE.ShadowMaterial({ opacity: 0.12 });
    this.shadowPlane = new THREE.Mesh(planeGeo, planeMat);
    this.shadowPlane.rotation.x = -Math.PI / 2;
    this.shadowPlane.position.y = -0.005;
    this.shadowPlane.receiveShadow = true;
    this.scene.add(this.shadowPlane);

    // Resize observer
    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);

    document.addEventListener("visibilitychange", this.onVisibilityChange);

    this.requestRender();
  }

  setManagedLights(lights: THREE.Light[], shadowsUserEnabled = true): void {
    this.managedLights = lights;
    this.performanceManager.applyToRenderer(this.renderer, lights, shadowsUserEnabled);
    this.requestRender();
  }

  setPerformanceProfile(profile: PerformanceProfileId, shadowsUserEnabled = true): void {
    this.performanceManager.setProfile(profile);
    this.performanceManager.applyToRenderer(
      this.renderer,
      this.managedLights,
      shadowsUserEnabled
    );
    this.requestRender();
  }

  setTransformDragging(dragging: boolean): void {
    this.isTransformDragging = dragging;
    this.controls.enabled = !dragging;
    this.requestRender();
  }

  setAnimating(animating: boolean): void {
    this.isAnimating = animating;
    if (animating) this.requestRender();
  }

  setBackground(mode: ViewportBackground): void {
    if (mode === "light") {
      this.scene.background = new THREE.Color("#F5F6F0");
    } else if (mode === "studio") {
      this.scene.background = new THREE.Color("#222720");
    } else {
      this.scene.background = new THREE.Color("#171916");
    }
    this.requestRender();
  }

  setGridVisible(visible: boolean): void {
    this.gridHelper.visible = visible;
    this.requestRender();
  }

  getModel(): THREE.Group | null {
    return this.currentModel;
  }

  /**
   * Replaces the active model in the scene and safely disposes GPU resources
   * belonging to the previous model.
   */
  setModel(group: THREE.Group): void {
    const previous = this.currentModel;
    if (previous) {
      this.scene.remove(previous);
      this.resourceManager.disposeObjectTree(previous, this.scene);
    }

    this.currentModel = group;
    this.scene.add(group);

    // Center X/Z and place bottom on Y=0
    const box = new THREE.Box3().setFromObject(group);
    if (!box.isEmpty()) {
      const size = new THREE.Vector3();
      const center = new THREE.Vector3();
      box.getSize(size);
      box.getCenter(center);

      group.position.x -= center.x;
      group.position.y -= box.min.y;
      group.position.z -= center.z;
    }

    this.fitCameraToModel();
    this.requestRender();
  }

  fitCameraToModel(): void {
    if (!this.currentModel) return;
    const box = new THREE.Box3().setFromObject(this.currentModel);
    if (box.isEmpty()) return;

    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);

    const maxDim = Math.max(size.x, size.y, size.z, 1.5);
    const fov = this.camera.fov * (Math.PI / 180);
    const cameraDistance = Math.abs(maxDim / Math.sin(fov / 2)) * 0.85;

    this.camera.position.set(
      center.x + cameraDistance * 0.78,
      center.y + cameraDistance * 0.55,
      center.z + cameraDistance * 0.78
    );
    this.controls.target.copy(center);
    this.controls.update();
    this.requestRender();
  }

  /**
   * Requests a render on the next animation frame. Avoids spinning the GPU
   * when the scene is idle or the browser tab is hidden.
   */
  requestRender = (): void => {
    this.needsRender = true;
    if (this.rafId === null && !document.hidden) {
      this.rafId = requestAnimationFrame(this.tick);
    }
  };

  private tick = (now: number): void => {
    this.rafId = null;
    if (document.hidden) return;

    const dampingUpdated = this.controls.update();
    const shouldKeepRunning =
      this.needsRender ||
      dampingUpdated ||
      this.isControlsActive ||
      this.isTransformDragging ||
      this.isAnimating;

    if (shouldKeepRunning) {
      const renderStart = performance.now();
      this.renderer.render(this.scene, this.camera);
      const renderMs = performance.now() - renderStart;

      this.needsRender = false;

      if (this.lastRenderTime > 0 && now - this.lastRenderTime < 250) {
        const metrics = this.performanceManager.recordFrame(Math.max(renderMs, now - this.lastRenderTime));
        this.callbacks.onFrameMetrics?.(metrics);
      }
      this.lastRenderTime = now;

      if (
        dampingUpdated ||
        this.isControlsActive ||
        this.isTransformDragging ||
        this.isAnimating
      ) {
        this.rafId = requestAnimationFrame(this.tick);
      }
    }
  };

  private handleResize(): void {
    const width = Math.max(this.container.clientWidth, 1);
    const height = Math.max(this.container.clientHeight, 1);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
    this.requestRender();
  }

  dispose(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    document.removeEventListener("visibilitychange", this.onVisibilityChange);
    this.resizeObserver.disconnect();

    if (this.currentModel) {
      this.scene.remove(this.currentModel);
      this.resourceManager.disposeObjectTree(this.currentModel, this.scene);
      this.currentModel = null;
    }

    this.shadowPlane.geometry.dispose();
    (this.shadowPlane.material as THREE.Material).dispose();
    this.gridHelper.geometry.dispose();
    if (Array.isArray(this.gridHelper.material)) {
      this.gridHelper.material.forEach((m) => m.dispose());
    } else {
      this.gridHelper.material.dispose();
    }

    this.controls.dispose();
    this.renderer.dispose();

    if (this.container.contains(this.renderer.domElement)) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
