import { defineConfig } from 'vitest/config';

// Each DB test file migrates and seeds its own database; run files one at a time for stable timings.
export default defineConfig({ test: { fileParallelism: false, hookTimeout: 60000, testTimeout: 60000 } });
