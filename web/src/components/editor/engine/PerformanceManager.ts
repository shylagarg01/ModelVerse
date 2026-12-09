import * as THREE from "three";
import type { PerformanceProfileConfig, PerformanceProfileId } from "./types.js";

export const PERFORMANCE_PROFILES: Record<PerformanceProfileId, PerformanceProfileConfig> = {
  economy: {
    id: "economy",
    label: "Economy (Laptop)",
    description: "Lowest GPU & battery usage. Shadows off, 1x pixel ratio.",
    maxPixelRatio: 1,
    shadowsEnabled: false,
    shadowMapSize: 512,
    toneMapping: "none",
  },
  balanced: {
    id: "balanced",
    label: "Balanced",
    description: "Good clarity and smooth speed on most laptops.",
    maxPixelRatio: 1.5,
    shadowsEnabled: true,
    shadowMapSize: 1024,
    toneMapping: "aces",
  },
  quality: {
    id: "quality",
    label: "Quality",
    description: "Sharpest detail and soft shadows for capable GPUs.",
    maxPixelRatio: 2,
    shadowsEnabled: true,
    shadowMapSize: 2048,
    toneMapping: "aces",
  },
};

export interface PerformanceMetrics {
  fps: number;
  avgFrameMs: number;
  recommendedProfile: PerformanceProfileId | null;
}

/**
 * Manages adaptive rendering profiles and monitors frame timings to recommend
 * lighter settings on slower hardware without claiming exact GPU memory.
 */
export class PerformanceManager {
  private profile: PerformanceProfileId = "balanced";
  private frameTimes: number[] = [];
  private slowFrameStreak = 0;
  private recommendedProfile: PerformanceProfileId | null = null;

  constructor(initialProfile: PerformanceProfileId = "balanced") {
    this.profile = initialProfile;
  }

  getProfile(): PerformanceProfileId {
    return this.profile;
  }

  getConfig(): PerformanceProfileConfig {
    return PERFORMANCE_PROFILES[this.profile];
  }

  setProfile(profile: PerformanceProfileId): PerformanceProfileConfig {
    this.profile = profile;
    this.frameTimes = [];
    this.slowFrameStreak = 0;
    this.recommendedProfile = null;
    return PERFORMANCE_PROFILES[profile];
  }

  /**
   * Applies the active performance profile to the Three.js renderer and shadow-casting lights.
   */
  applyToRenderer(
    renderer: THREE.WebGLRenderer,
    lights: THREE.Light[] = [],
    shadowsUserEnabled = true
  ): void {
    const cfg = this.getConfig();
    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    renderer.setPixelRatio(Math.min(dpr, cfg.maxPixelRatio));

    const allowShadows = cfg.shadowsEnabled && shadowsUserEnabled;
    renderer.shadowMap.enabled = allowShadows;
    renderer.shadowMap.type =
      cfg.id === "quality" ? THREE.PCFShadowMap : THREE.BasicShadowMap;

    renderer.toneMapping =
      cfg.toneMapping === "aces" ? THREE.ACESFilmicToneMapping : THREE.NoToneMapping;
    renderer.toneMappingExposure = cfg.toneMapping === "aces" ? 1.1 : 1.0;

    for (const light of lights) {
      const shadowLight = light as THREE.DirectionalLight | THREE.SpotLight | THREE.PointLight;
      if ("castShadow" in shadowLight) {
        shadowLight.castShadow = allowShadows;
      }
      if ("shadow" in shadowLight && shadowLight.shadow) {
        if (
          shadowLight.shadow.mapSize.width !== cfg.shadowMapSize ||
          shadowLight.shadow.mapSize.height !== cfg.shadowMapSize
        ) {
          shadowLight.shadow.mapSize.set(cfg.shadowMapSize, cfg.shadowMapSize);
          if (shadowLight.shadow.map) {
            shadowLight.shadow.map.dispose();
            shadowLight.shadow.map = null;
          }
        }
      }
    }
  }

  /**
   * Records a rendered frame duration in milliseconds and updates recommendations.
   */
  recordFrame(frameMs: number): PerformanceMetrics {
    if (frameMs > 0 && frameMs < 1000) {
      this.frameTimes.push(frameMs);
      if (this.frameTimes.length > 30) {
        this.frameTimes.shift();
      }
    }

    const avgFrameMs =
      this.frameTimes.length > 0
        ? this.frameTimes.reduce((a, b) => a + b, 0) / this.frameTimes.length
        : 16.6;
    const fps = avgFrameMs > 0 ? Math.min(120, Math.round(1000 / avgFrameMs)) : 60;

    if (avgFrameMs > 42 && this.frameTimes.length >= 12) {
      this.slowFrameStreak++;
      if (this.slowFrameStreak >= 10) {
        if (this.profile === "quality") {
          this.recommendedProfile = "balanced";
        } else if (this.profile === "balanced") {
          this.recommendedProfile = "economy";
        }
      }
    } else {
      this.slowFrameStreak = 0;
    }

    return {
      fps,
      avgFrameMs: Math.round(avgFrameMs * 10) / 10,
      recommendedProfile: this.recommendedProfile,
    };
  }
}
