import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import type { LightingState, ViewportBackground } from "../engine/types";

const DB_NAME = "modelverse-studio-db";
const DB_VERSION = 1;
const STORE_NAME = "projects";
const AUTOSAVE_KEY = "autosave-latest";

export interface SavedProjectRecord {
  id: string;
  name: string;
  updatedAt: number;
  glbBuffer?: ArrayBuffer;
  lighting: LightingState;
  viewportBg: ViewportBackground;
  showGrid: boolean;
}

/**
 * Independent local IndexedDB project storage for ModelVerse Studio.
 * Does not touch the website's authentication database.
 */
export class ProjectStorage {
  private openDb(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === "undefined") {
        reject(new Error("IndexedDB is not available in this browser."));
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "id" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error("Failed to open IndexedDB."));
    });
  }

  /**
   * Saves the current model and editor state as a GLB checkpoint in IndexedDB.
   */
  async saveCheckpoint(options: {
    id?: string;
    name: string;
    model: THREE.Group;
    lighting: LightingState;
    viewportBg: ViewportBackground;
    showGrid: boolean;
  }): Promise<{ savedAt: number; sizeKB: number }> {
    const exporter = new GLTFExporter();
    const glbBuffer = await new Promise<ArrayBuffer>((resolve, reject) => {
      exporter.parse(
        options.model,
        (res) => {
          if (res instanceof ArrayBuffer) resolve(res);
          else resolve(new TextEncoder().encode(JSON.stringify(res)).buffer);
        },
        (err) => reject(err instanceof Error ? err : new Error("Serialization failed.")),
        { binary: true, onlyVisible: false }
      );
    });

    // Guard against huge models exceeding browser IndexedDB quotas (> 40MB)
    if (glbBuffer.byteLength > 40 * 1024 * 1024) {
      throw new Error(
        "Model is too large (> 40 MB) for automatic local browser storage. Please export GLB to save your work."
      );
    }

    const db = await this.openDb();
    const savedAt = Date.now();
    const record: SavedProjectRecord = {
      id: options.id || AUTOSAVE_KEY,
      name: options.name,
      updatedAt: savedAt,
      glbBuffer,
      lighting: options.lighting,
      viewportBg: options.viewportBg,
      showGrid: options.showGrid,
    };

    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readwrite");
        const store = tx.objectStore(STORE_NAME);
        store.put(record);
        tx.oncomplete = () => resolve();
        tx.onerror = () => {
          const err = tx.error;
          if (err && err.name === "QuotaExceededError") {
            reject(new Error("Browser storage quota exceeded. Export GLB to save externally."));
          } else {
            reject(err ?? new Error("Failed to write project to IndexedDB."));
          }
        };
      });
    } finally {
      db.close();
    }

    return {
      savedAt,
      sizeKB: Math.round(glbBuffer.byteLength / 1024),
    };
  }

  async loadLatestCheckpoint(): Promise<SavedProjectRecord | null> {
    try {
      const db = await this.openDb();
      try {
        return await new Promise<SavedProjectRecord | null>((resolve, reject) => {
          const tx = db.transaction(STORE_NAME, "readonly");
          const store = tx.objectStore(STORE_NAME);
          const req = store.get(AUTOSAVE_KEY);
          req.onsuccess = () => resolve((req.result as SavedProjectRecord) ?? null);
          req.onerror = () => reject(req.error);
        });
      } finally {
        db.close();
      }
    } catch {
      return null;
    }
  }

  async parseSavedModel(record: SavedProjectRecord): Promise<THREE.Group | null> {
    if (!record.glbBuffer) return null;
    const loader = new GLTFLoader();
    const gltf = await loader.parseAsync(record.glbBuffer, "");
    return gltf.scene;
  }

  async clearLatestCheckpoint(): Promise<void> {
    try {
      const db = await this.openDb();
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(STORE_NAME, "readwrite");
          tx.objectStore(STORE_NAME).delete(AUTOSAVE_KEY);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
      } finally {
        db.close();
      }
    } catch {
      // Ignore cleanup errors
    }
  }
}
