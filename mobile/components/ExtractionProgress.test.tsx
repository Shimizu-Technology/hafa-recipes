import React from 'react';
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('./Themed', () => ({
  Text: (props: { children?: React.ReactNode }) => React.createElement('Text', props, props.children),
  useColors: () => ({ border: '#333', textSecondary: '#aaa', textMuted: '#888', error: '#f00' }),
}));
import ExtractionProgress from './ExtractionProgress';

function textOf(renderer: ReturnType<typeof create>) {
  return renderer.root.findAll(node => String(node.type) === 'Text').map(node => node.children.join('')).join('\n');
}

describe('plain-language import details', () => {
  it('explains automatic retry in plain words without attempt counters or elapsed timers', async () => {
    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(<ExtractionProgress progress={0} currentStep="queued" message="Queued for extraction" elapsedTime={23}
        isRetrying attemptCount={0} maxAttempts={3} />);
    });
    const renderedText = textOf(renderer);
    expect(renderedText).toContain('trying again automatically');
    expect(renderedText).not.toContain('Attempt 1 of 3');
    expect(renderedText).not.toContain('Elapsed');
    expect(renderedText).not.toContain('Queued for extraction');
    await act(async () => renderer.unmount());
  });

  it('explains what happened and what to do next when an import fails, hiding raw queue messages', async () => {
    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(<ExtractionProgress progress={0} currentStep="queued" message="Queued for extraction" elapsedTime={23}
        error="We couldn’t read a recipe from this link." terminalStatus="failed" />);
    });
    const renderedText = textOf(renderer);
    expect(renderedText).toContain('We couldn’t read a recipe from this link.');
    expect(renderedText).toContain('Try again');
    expect(renderedText).not.toContain('Queued for extraction');
    expect(renderedText).not.toContain('Elapsed');
    await act(async () => renderer.unmount());
  });
});
