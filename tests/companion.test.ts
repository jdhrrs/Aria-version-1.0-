import {describe, it, expect} from 'vitest';
import {calculateContentHash} from '../server/webLearner';
import {SOURCE_REGISTRY} from '../server/sourceAdapters';

describe('Aria Companion Engine Tests', () => {
  it('calculates secure content hashes correctly', () => {
    const text = 'Quantum computing leverages superposition and entanglement.';
    const hash1 = calculateContentHash(text);
    const hash2 = calculateContentHash(text);
    expect(hash1).toBe(hash2);
    expect(typeof hash1).toBe('string');
    expect(hash1.length).toBeGreaterThan(0);
  });

  it('contains expected public source adapters with licenses', () => {
    const sources = Object.values(SOURCE_REGISTRY);
    expect(sources.length).toBeGreaterThanOrEqual(8);
    const wiki = sources.find((s) => s.id === 'wikipedia');
    expect(wiki).toBeDefined();
    expect(wiki?.license).toContain('CC BY');

    const gutenberg = sources.find((s) => s.id === 'gutenberg');
    expect(gutenberg).toBeDefined();
    expect(gutenberg?.license).toContain('Public Domain');
  });
});
