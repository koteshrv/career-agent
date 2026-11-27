import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ensureReadableStreamAsyncIterator, readPdfPageText } from '../src/lib/pdfjsCompat.ts';

test('ensureReadableStreamAsyncIterator adds working async iteration when missing', async () => {
  class FakeStream<T> {
    private chunks: T[];
    locked = false;
    canceled = false;
    constructor(chunks: T[]) {
      this.chunks = [...chunks];
    }
    getReader() {
      this.locked = true;
      let i = 0;
      return {
        read: async () => {
          if (i < this.chunks.length) return { done: false as const, value: this.chunks[i++] };
          return { done: true as const, value: undefined };
        },
        cancel: async () => {
          this.canceled = true;
        },
        releaseLock: () => {
          this.locked = false;
        },
      };
    }
  }

  ensureReadableStreamAsyncIterator(FakeStream as unknown as typeof ReadableStream);
  assert.equal(typeof (FakeStream.prototype as unknown as Record<symbol, unknown>)[Symbol.asyncIterator], 'function');

  const full = new FakeStream(['a', 'b', 'c']);
  const out: string[] = [];
  for await (const chunk of full as unknown as AsyncIterable<string>) out.push(chunk);
  assert.deepEqual(out, ['a', 'b', 'c']);
  assert.equal(full.locked, false);
  assert.equal(full.canceled, false);

  const partial = new FakeStream(['x', 'y', 'z']);
  for await (const chunk of partial as unknown as AsyncIterable<string>) {
    assert.equal(chunk, 'x');
    break;
  }
  assert.equal(partial.locked, false);
  assert.equal(partial.canceled, true);
});

test('ensureReadableStreamAsyncIterator preserves existing asyncIterator and ignores frozen prototype', () => {
  const existing = async function* () {
    yield 'native';
  };
  class NativeStream {}
  (NativeStream.prototype as unknown as Record<symbol, unknown>)[Symbol.asyncIterator] = existing;
  ensureReadableStreamAsyncIterator(NativeStream as unknown as typeof ReadableStream);
  assert.equal((NativeStream.prototype as unknown as Record<symbol, unknown>)[Symbol.asyncIterator], existing);

  class FrozenStream {}
  Object.freeze(FrozenStream.prototype);
  assert.doesNotThrow(() => ensureReadableStreamAsyncIterator(FrozenStream as unknown as typeof ReadableStream));
});

test('readPdfPageText reads streamTextContent via getReader without Symbol.asyncIterator', async () => {
  const chunks = [
    { items: [{ str: 'Jane' }, { str: 'Doe', hasEOL: true }] },
    { items: [{ str: 'Engineer' }] },
  ];
  const fakeStream = {
    [Symbol.asyncIterator]() {
      throw new TypeError("undefined is not a function (near '...e of t...')");
    },
    getReader() {
      let i = 0;
      let released = false;
      return {
        read: async () => (i < chunks.length ? { done: false as const, value: chunks[i++] } : { done: true as const, value: undefined }),
        releaseLock: () => {
          released = true;
        },
        get isReleased() {
          return released;
        },
      };
    },
  };

  const text = await readPdfPageText({
    streamTextContent: () => fakeStream as unknown as ReadableStream<{ items: Array<{ str: string; hasEOL?: boolean } | { type: string }> }>,
    getTextContent: async () => {
      throw new Error('should not call getTextContent when streamTextContent exists');
    },
  });

  assert.equal(text, 'Jane Doe\n Engineer');
});

test('readPdfPageText falls back to getTextContent for XFA pages', async () => {
  const text = await readPdfPageText({
    _transport: { _htmlForXfa: true },
    streamTextContent: () => {
      throw new Error('should not call streamTextContent for XFA');
    },
    getTextContent: async () => ({ items: [{ str: 'XFA' }, { str: 'Resume' }] }),
  });

  assert.equal(text, 'XFA Resume');
});
