// Temporary check: does the editor wrap long input?
import { describe, it, expect } from 'vitest';
import React from 'react';
import { render } from 'ink-testing-library';
import { Editor } from './Editor.js';

const strip = (s: string | undefined) => (s ?? '').replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '');

describe('Editor wrapping', () => {
  it('wraps a long single line into multiple visual lines', async () => {
    const longText = 'mot-hai-ba-bon-nam-sau-bay-tam-chin-muoi-mot-hai-ba-bon-nam-sau-bay-tam-chin-muoi-mot-hai-ba-bon-nam-sau';
    const instance = render(
      <Editor value={longText} width={30} onSubmit={() => {}} />
    );
    await new Promise((r) => setTimeout(r, 200));
    const out = strip(instance.lastFrame());
    console.log('OUTPUT:\n' + out);
    const lines = out.split('\n').filter((l) => l.trim().length > 0);
    expect(lines.length).toBeGreaterThan(1);
  });
});
