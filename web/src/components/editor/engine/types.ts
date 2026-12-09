import type * as THREE from "three";

export type PerformanceProfileId = "economy" | "balanced" | "quality";

export interface PerformanceProfileConfig {
  id: PerformanceProfileId;
  label: string;
  description: string;
  maxPixelRatio: number;
  shadowsEnabled: boolean;
  shadowMapSize: number;
  toneMapping: "none" | "aces";
}

export type ViewportBackground = "light" | "studio" | "dark";

export type TransformMode = "select" | "translate" | "rotate" | "scale";

export type TransformSpace = "local" | "world";

export type FeatureSupportLevel = "Supported" | "Partially supported" | "Limited" | "Unsupported";

export interface CompatibilityReport {
  format: string;
  geometryStatus: FeatureSupportLevel;
  individualMeshSelection: FeatureSupportLevel;
  materialEditing: FeatureSupportLevel;
  textureEditing: FeatureSupportLevel;
  geometryEditing: FeatureSupportLevel;
  meshCount: number;
  groupCount: number;
  materialCount: number;
  materialTypes: string[];
  textureCount: number;
  hasAnimations: boolean;
  animationCount: number;
  hasSkinning: boolean;
  hasMorphTargets: boolean;
  triangleCount: number;
  vertexCount: number;
  complexity: "Low" | "Medium" | "High" | "Very High";
  estimatedMemoryMB: number;
  warnings: string[];
  notes: string[];
}

export interface EditorStats {
  triangles: number;
  vertices: number;
  meshCount: number;
  dimensions: { x: number; y: number; z: number };
}

export interface HierarchyNode {
  uuid: string;
  name: string;
  type: "Group" | "Mesh" | "SkinnedMesh" | "Light" | "Object3D";
  visible: boolean;
  locked: boolean;
  triangleCount: number;
  children: HierarchyNode[];
}

export type MaterialPresetId =
  | "chrome"
  | "glass"
  | "matte"
  | "glossy-metal"
  | "wood"
  | "plastic"
  | "neon";

export type LightingPresetId =
  | "studio"
  | "outdoor"
  | "sunset"
  | "dark-room"
  | "product";

export interface LightingState {
  preset: LightingPresetId;
  ambientColor: string;
  ambientIntensity: number;
  keyColor: string;
  keyIntensity: number;
  keyPosition: [number, number, number];
  fillColor: string;
  fillIntensity: number;
  pointEnabled: boolean;
  pointColor: string;
  pointIntensity: number;
  pointPosition: [number, number, number];
  spotEnabled: boolean;
  spotColor: string;
  spotIntensity: number;
  spotPosition: [number, number, number];
  shadowsEnabled: boolean;
  environmentEnabled: boolean;
}

export interface MaterialSnapshot {
  type: string;
  color?: string;
  roughness?: number;
  metalness?: number;
  opacity?: number;
  transparent?: boolean;
  emissive?: string;
  emissiveIntensity?: number;
  wireframe?: boolean;
  flatShading?: boolean;
}

export interface TransformSnapshot {
  position: [number, number, number];
  rotation: [number, number, number]; // radians
  scale: [number, number, number];
}

export interface EditorCommand {
  id: string;
  label: string;
  execute(): void;
  undo(): void;
}

export interface PresetModel {
  id: string;
  name: string;
  category: string;
  create: () => THREE.Group;
}
