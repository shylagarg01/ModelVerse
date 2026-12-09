import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import type { LightingPresetId, LightingState } from "./types";

export const LIGHTING_PRESETS: Record<
  LightingPresetId,
  { label: string; state: Omit<LightingState, "preset"> }
> = {
  studio: {
    label: "Studio",
    state: {
      ambientColor: "#ffffff",
      ambientIntensity: 0.85,
      keyColor: "#ffffff",
      keyIntensity: 1.8,
      keyPosition: [6, 10, 6],
      fillColor: "#a5b4fc",
      fillIntensity: 0.75,
      pointEnabled: false,
      pointColor: "#c5f467",
      pointIntensity: 1.5,
      pointPosition: [0, 4, 3],
      spotEnabled: false,
      spotColor: "#ffffff",
      spotIntensity: 2.0,
      spotPosition: [-4, 7, 4],
      shadowsEnabled: true,
      environmentEnabled: false,
    },
  },
  outdoor: {
    label: "Outdoor",
    state: {
      ambientColor: "#d8ecff",
      ambientIntensity: 1.1,
      keyColor: "#fff4d6",
      keyIntensity: 2.2,
      keyPosition: [8, 14, 5],
      fillColor: "#93c5fd",
      fillIntensity: 0.9,
      pointEnabled: false,
      pointColor: "#ffffff",
      pointIntensity: 1.0,
      pointPosition: [0, 5, 0],
      spotEnabled: false,
      spotColor: "#ffffff",
      spotIntensity: 1.5,
      spotPosition: [0, 8, 4],
      shadowsEnabled: true,
      environmentEnabled: true,
    },
  },
  sunset: {
    label: "Sunset",
    state: {
      ambientColor: "#fde68a",
      ambientIntensity: 0.6,
      keyColor: "#fb923c",
      keyIntensity: 2.1,
      keyPosition: [-9, 4, 6],
      fillColor: "#6366f1",
      fillIntensity: 0.65,
      pointEnabled: false,
      pointColor: "#f97316",
      pointIntensity: 1.4,
      pointPosition: [3, 2, 3],
      spotEnabled: false,
      spotColor: "#fbbf24",
      spotIntensity: 2.0,
      spotPosition: [-4, 5, 4],
      shadowsEnabled: true,
      environmentEnabled: false,
    },
  },
  "dark-room": {
    label: "Dark Room",
    state: {
      ambientColor: "#334155",
      ambientIntensity: 0.35,
      keyColor: "#e2e8f0",
      keyIntensity: 1.1,
      keyPosition: [4, 7, 4],
      fillColor: "#547a24",
      fillIntensity: 0.45,
      pointEnabled: true,
      pointColor: "#c5f467",
      pointIntensity: 2.2,
      pointPosition: [-2.5, 3, 2.5],
      spotEnabled: false,
      spotColor: "#ffffff",
      spotIntensity: 2.5,
      spotPosition: [0, 6, 3],
      shadowsEnabled: true,
      environmentEnabled: false,
    },
  },
  product: {
    label: "Product Photo",
    state: {
      ambientColor: "#ffffff",
      ambientIntensity: 1.0,
      keyColor: "#ffffff",
      keyIntensity: 1.6,
      keyPosition: [5, 9, 7],
      fillColor: "#e8eedc",
      fillIntensity: 1.1,
      pointEnabled: false,
      pointColor: "#ffffff",
      pointIntensity: 1.0,
      pointPosition: [0, 4, -4],
      spotEnabled: true,
      spotColor: "#ffffff",
      spotIntensity: 2.2,
      spotPosition: [0, 8, 2],
      shadowsEnabled: true,
      environmentEnabled: true,
    },
  },
};

export function createInitialLightingState(): LightingState {
  return {
    preset: "studio",
    ...LIGHTING_PRESETS.studio.state,
  };
}

/**
 * Manages scene lights, presets, and optional lightweight RoomEnvironment reflections.
 */
export class LightingManager {
  readonly ambientLight: THREE.AmbientLight;
  readonly keyLight: THREE.DirectionalLight;
  readonly fillLight: THREE.DirectionalLight;
  readonly pointLight: THREE.PointLight;
  readonly spotLight: THREE.SpotLight;

  private scene: THREE.Scene;
  private renderer: THREE.WebGLRenderer;
  private pmremGenerator: THREE.PMREMGenerator | null = null;
  private envRenderTarget: THREE.WebGLRenderTarget | null = null;

  constructor(scene: THREE.Scene, renderer: THREE.WebGLRenderer) {
    this.scene = scene;
    this.renderer = renderer;

    this.ambientLight = new THREE.AmbientLight(0xffffff, 0.85);
    this.keyLight = new THREE.DirectionalLight(0xffffff, 1.8);
    this.keyLight.position.set(6, 10, 6);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(1024, 1024);

    this.fillLight = new THREE.DirectionalLight(0xa5b4fc, 0.75);
    this.fillLight.position.set(-6, 4, -6);

    this.pointLight = new THREE.PointLight(0xc5f467, 1.5, 25);
    this.pointLight.position.set(0, 4, 3);
    this.pointLight.visible = false;

    this.spotLight = new THREE.SpotLight(0xffffff, 2.0, 30, Math.PI / 5, 0.4);
    this.spotLight.position.set(0, 8, 2);
    this.spotLight.visible = false;

    this.scene.add(
      this.ambientLight,
      this.keyLight,
      this.fillLight,
      this.pointLight,
      this.spotLight
    );
  }

  getShadowCastingLights(): THREE.Light[] {
    return [this.keyLight];
  }

  applyState(state: LightingState, allowEnvironment = true): void {
    this.ambientLight.color.set(state.ambientColor);
    this.ambientLight.intensity = state.ambientIntensity;

    this.keyLight.color.set(state.keyColor);
    this.keyLight.intensity = state.keyIntensity;
    this.keyLight.position.set(...state.keyPosition);

    this.fillLight.color.set(state.fillColor);
    this.fillLight.intensity = state.fillIntensity;

    this.pointLight.visible = state.pointEnabled;
    this.pointLight.color.set(state.pointColor);
    this.pointLight.intensity = state.pointIntensity;
    this.pointLight.position.set(...state.pointPosition);

    this.spotLight.visible = state.spotEnabled;
    this.spotLight.color.set(state.spotColor);
    this.spotLight.intensity = state.spotIntensity;
    this.spotLight.position.set(...state.spotPosition);

    this.setEnvironmentEnabled(state.environmentEnabled && allowEnvironment);
  }

  private setEnvironmentEnabled(enabled: boolean): void {
    if (enabled) {
      if (!this.envRenderTarget) {
        if (!this.pmremGenerator) {
          this.pmremGenerator = new THREE.PMREMGenerator(this.renderer);
        }
        const roomEnv = new RoomEnvironment();
        this.envRenderTarget = this.pmremGenerator.fromScene(roomEnv, 0.04);
        roomEnv.dispose();
      }
      this.scene.environment = this.envRenderTarget.texture;
    } else {
      this.scene.environment = null;
    }
  }

  dispose(): void {
    this.scene.environment = null;
    if (this.envRenderTarget) {
      this.envRenderTarget.dispose();
      this.envRenderTarget = null;
    }
    if (this.pmremGenerator) {
      this.pmremGenerator.dispose();
      this.pmremGenerator = null;
    }
    this.scene.remove(
      this.ambientLight,
      this.keyLight,
      this.fillLight,
      this.pointLight,
      this.spotLight
    );
    this.ambientLight.dispose();
    this.keyLight.dispose();
    this.fillLight.dispose();
    this.pointLight.dispose();
    this.spotLight.dispose();
  }
}
