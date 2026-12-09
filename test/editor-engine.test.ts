import { describe, expect, it } from "vitest";
// @ts-expect-error -- three is installed in web/node_modules
import * as THREE from "../web/node_modules/three/build/three.module.js";
import { CompatibilityAnalyzer } from "../web/src/components/editor/engine/CompatibilityAnalyzer.js";
import { HierarchyManager } from "../web/src/components/editor/engine/HierarchyManager.js";
import { MaterialManager } from "../web/src/components/editor/engine/MaterialManager.js";
import {
  HistoryManager,
  RenameObjectCommand,
  ToggleVisibilityCommand,
  TransformObjectCommand,
} from "../web/src/components/editor/engine/HistoryManager.js";
import { ResourceManager } from "../web/src/components/editor/engine/ResourceManager.js";
import { PerformanceManager } from "../web/src/components/editor/engine/PerformanceManager.js";

describe("ModelVerse 3D Studio Engine", () => {
  it("analyzes multi-mesh model compatibility accurately", () => {
    const group = new THREE.Group();
    const box = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({ color: "#547A24" })
    );
    box.name = "BoxPart";
    const legacy = new THREE.Mesh(
      new THREE.SphereGeometry(0.5, 8, 8),
      new THREE.MeshBasicMaterial({ color: "#ffffff" })
    );
    legacy.name = "BasicSphere";
    group.add(box, legacy);

    const analyzer = new CompatibilityAnalyzer();
    const report = analyzer.analyze(group, "glb", []);

    expect(report.format).toBe("GLB");
    expect(report.meshCount).toBe(2);
    expect(report.individualMeshSelection).toBe("Supported");
    expect(report.geometryStatus).toBe("Supported");
    expect(report.triangleCount).toBeGreaterThan(12);
    expect(report.materialTypes).toContain("MeshStandardMaterial");
    expect(report.materialTypes).toContain("MeshBasicMaterial");
  });

  it("builds nested hierarchy and clones objects safely", () => {
    const root = new THREE.Group();
    const subGroup = new THREE.Group();
    subGroup.name = "Wheels";
    const wheel = new THREE.Mesh(
      new THREE.CylinderGeometry(0.5, 0.5, 0.2, 8),
      new THREE.MeshStandardMaterial({ color: "#222222" })
    );
    wheel.name = "FrontLeft";
    subGroup.add(wheel);
    root.add(subGroup);

    const mgr = new HierarchyManager();
    const tree = mgr.buildTree(root);
    expect(tree).toHaveLength(1);
    expect(tree[0]?.name).toBe("Wheels");
    expect(tree[0]?.children).toHaveLength(1);
    expect(tree[0]?.children[0]?.name).toBe("FrontLeft");

    const cloned = mgr.cloneObject(wheel) as THREE.Mesh;
    expect(cloned.name).toBe("FrontLeft Copy");
    expect(cloned.material).not.toBe(wheel.material);
    expect(cloned.geometry).toBe(wheel.geometry);
  });

  it("supports undo and redo for transform, rename, and visibility commands", () => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    mesh.name = "Cube";
    const history = new HistoryManager(20);

    history.execute(new RenameObjectCommand(mesh, "Cube", "RenamedCube"));
    expect(mesh.name).toBe("RenamedCube");

    history.execute(new ToggleVisibilityCommand(mesh, false));
    expect(mesh.visible).toBe(false);

    history.execute(
      new TransformObjectCommand(
        mesh,
        { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
        { position: [2, 1, 0], rotation: [0, 0, 0], scale: [2, 2, 2] }
      )
    );
    expect(mesh.position.x).toBe(2);
    expect(mesh.scale.x).toBe(2);

    history.undo();
    expect(mesh.position.x).toBe(0);
    expect(mesh.scale.x).toBe(1);

    history.undo();
    expect(mesh.visible).toBe(true);

    history.undo();
    expect(mesh.name).toBe("Cube");

    history.redo();
    expect(mesh.name).toBe("RenamedCube");
  });

  it("converts non-PBR material to MeshStandardMaterial while preserving color", () => {
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial({ color: "#ff0000", opacity: 0.5, transparent: true })
    );
    const matMgr = new MaterialManager();
    const converted = matMgr.convertToPBR(mesh, 0);
    expect(converted).toBeInstanceOf(THREE.MeshStandardMaterial);
    expect(converted?.color.getHexString()).toBe("ff0000");
    expect(converted?.opacity).toBe(0.5);
    expect(converted?.transparent).toBe(true);
  });

  it("disposes removed object resources without destroying shared geometry still in scene", () => {
    const scene = new THREE.Scene();
    const sharedGeom = new THREE.BoxGeometry(1, 1, 1);
    let geomDisposed = false;
    sharedGeom.dispose = () => {
      geomDisposed = true;
    };

    const meshA = new THREE.Mesh(sharedGeom, new THREE.MeshStandardMaterial());
    const meshB = new THREE.Mesh(sharedGeom, new THREE.MeshStandardMaterial());
    scene.add(meshA, meshB);

    const rm = new ResourceManager();
    scene.remove(meshA);
    const res1 = rm.disposeObjectTree(meshA, scene);
    expect(res1.geometriesDisposed).toBe(0);
    expect(geomDisposed).toBe(false);

    scene.remove(meshB);
    const res2 = rm.disposeObjectTree(meshB, scene);
    expect(res2.geometriesDisposed).toBe(1);
    expect(geomDisposed).toBe(true);
  });

  it("recommends lighter profile after sustained slow frames", () => {
    const pm = new PerformanceManager("quality");
    let recommendation: string | null = null;
    for (let i = 0; i < 25; i++) {
      recommendation = pm.recordFrame(60).recommendedProfile;
    }
    expect(recommendation).toBe("balanced");
  });
});
