import * as THREE from "three";
import type { PresetModel } from "./engine/types";

export const COLOR_SWATCHES = [
  "#547A24", // Forest Primary
  "#6F9140", // Forest Secondary
  "#C5F467", // Acid Lime / Accent
  "#E8EEDC", // Pale Sage Accent
  "#1E3A1A", // Deep Pine
  "#A66B16", // Warm Ochre / Wood
  "#C86446", // Terracotta
  "#222720", // Deep Charcoal Surface
  "#FFFFFF", // Pure White
  "#171916", // Dark Forest Background
];

function createGeometricPrism(): THREE.Group {
  const group = new THREE.Group();
  group.name = "ModelVerse Prism";

  const geom = new THREE.OctahedronGeometry(1.6, 0);
  const mat = new THREE.MeshStandardMaterial({
    color: "#547A24",
    roughness: 0.25,
    metalness: 0.8,
    flatShading: true,
  });
  const mesh = new THREE.Mesh(geom, mat);
  mesh.name = "Prism Body";
  mesh.castShadow = true;
  group.add(mesh);

  const ringGeom = new THREE.TorusGeometry(2.3, 0.08, 16, 64);
  const ringMat = new THREE.MeshStandardMaterial({
    color: "#C5F467",
    roughness: 0.2,
    metalness: 0.9,
  });
  const ring = new THREE.Mesh(ringGeom, ringMat);
  ring.rotation.x = Math.PI / 2.3;
  ring.name = "Orbital Ring";
  group.add(ring);

  return group;
}

function createModernChair(): THREE.Group {
  const group = new THREE.Group();
  group.name = "Modern Lounge Chair";

  const seatGeom = new THREE.BoxGeometry(2, 0.35, 2);
  const fabricMat = new THREE.MeshStandardMaterial({
    color: "#547A24",
    roughness: 0.7,
    metalness: 0.1,
  });
  const seat = new THREE.Mesh(seatGeom, fabricMat);
  seat.position.y = 1.0;
  seat.name = "Seat Cushion";
  seat.castShadow = true;
  group.add(seat);

  const backGeom = new THREE.BoxGeometry(2, 1.8, 0.35);
  const back = new THREE.Mesh(backGeom, fabricMat.clone());
  back.position.set(0, 2.0, -0.85);
  back.name = "Backrest";
  back.castShadow = true;
  group.add(back);

  const legMat = new THREE.MeshStandardMaterial({
    color: "#334155",
    roughness: 0.3,
    metalness: 0.8,
  });
  const legPositions: [number, number, number][] = [
    [-0.8, 0.5, -0.8],
    [0.8, 0.5, -0.8],
    [-0.8, 0.5, 0.8],
    [0.8, 0.5, 0.8],
  ];
  legPositions.forEach((pos, idx) => {
    const legGeom = new THREE.CylinderGeometry(0.06, 0.09, 1.0, 16);
    const leg = new THREE.Mesh(legGeom, legMat.clone());
    leg.position.set(...pos);
    leg.name = `Leg ${idx + 1}`;
    leg.castShadow = true;
    group.add(leg);
  });

  return group;
}

function createStylizedTree(): THREE.Group {
  const group = new THREE.Group();
  group.name = "Stylized Pine Tree";

  const trunkGeom = new THREE.CylinderGeometry(0.2, 0.35, 1.8, 8);
  const trunkMat = new THREE.MeshStandardMaterial({
    color: "#78350f",
    roughness: 0.9,
    metalness: 0.05,
  });
  const trunk = new THREE.Mesh(trunkGeom, trunkMat);
  trunk.position.y = 0.9;
  trunk.name = "Tree Trunk";
  trunk.castShadow = true;
  group.add(trunk);

  const foliageMat = new THREE.MeshStandardMaterial({
    color: "#10b981",
    roughness: 0.6,
    metalness: 0.1,
    flatShading: true,
  });

  const layers = [
    { radius: 1.6, height: 1.5, y: 1.9, name: "Lower Foliage" },
    { radius: 1.25, height: 1.3, y: 2.8, name: "Middle Foliage" },
    { radius: 0.85, height: 1.1, y: 3.6, name: "Top Foliage" },
  ];

  layers.forEach((layer) => {
    const coneGeom = new THREE.ConeGeometry(layer.radius, layer.height, 8);
    const cone = new THREE.Mesh(coneGeom, foliageMat.clone());
    cone.position.y = layer.y;
    cone.name = layer.name;
    cone.castShadow = true;
    group.add(cone);
  });

  return group;
}

function createSciFiCrate(): THREE.Group {
  const group = new THREE.Group();
  group.name = "Sci-Fi Cargo Crate";

  const crateGeom = new THREE.BoxGeometry(2, 2, 2);
  const bodyMat = new THREE.MeshStandardMaterial({
    color: "#0f172a",
    roughness: 0.35,
    metalness: 0.75,
  });
  const crate = new THREE.Mesh(crateGeom, bodyMat);
  crate.position.y = 1.0;
  crate.name = "Crate Body";
  crate.castShadow = true;
  group.add(crate);

  const bandGeom = new THREE.BoxGeometry(2.05, 0.3, 2.05);
  const bandMat = new THREE.MeshStandardMaterial({
    color: "#C5F467",
    roughness: 0.2,
    metalness: 0.85,
  });
  const band = new THREE.Mesh(bandGeom, bandMat);
  band.position.y = 1.0;
  band.name = "Neon Band";
  group.add(band);

  return group;
}

export const PRESETS: PresetModel[] = [
  { id: "prism", name: "Geometric Prism", category: "Abstract", create: createGeometricPrism },
  { id: "chair", name: "Modern Lounge Chair", category: "Furniture", create: createModernChair },
  { id: "tree", name: "Stylized Pine Tree", category: "Nature", create: createStylizedTree },
  { id: "crate", name: "Sci-Fi Cargo Crate", category: "Game Props", create: createSciFiCrate },
];
