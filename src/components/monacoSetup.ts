import * as monaco from 'monaco-editor';
import { loader } from '@monaco-editor/react';

let configured = false;

/**
 * Configures Monaco Editor to load from the local npm bundle rather than external CDNs,
 * guaranteeing reliable offline/desktop operation and zero external network failures.
 */
export function ensureMonacoConfigured(): void {
  if (configured) return;
  configured = true;

  // Provide an inert inline worker fallback when language workers are not split into separate chunks
  const g = globalThis as unknown as {
    MonacoEnvironment?: { getWorker: (_moduleId: string, _label: string) => Worker };
  };
  if (!g.MonacoEnvironment) {
    g.MonacoEnvironment = {
      getWorker() {
        const blob = new Blob(['self.onmessage = function() {};'], { type: 'application/javascript' });
        return new Worker(URL.createObjectURL(blob));
      },
    };
  }

  monaco.editor.defineTheme('gamedev-dark', {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'comment', foreground: '64748b', fontStyle: 'italic' },
      { token: 'keyword', foreground: '60a5fa' },
      { token: 'type', foreground: '93c5fd' },
      { token: 'string', foreground: '86efac' },
      { token: 'number', foreground: 'fcd34d' },
    ],
    colors: {
      'editor.background': '#0e1116',
      'editor.foreground': '#e2e8f0',
      'editor.lineHighlightBackground': '#151a23',
      'editorLineNumber.foreground': '#475569',
      'editorLineNumber.activeForeground': '#94a3b8',
      'editor.selectionBackground': '#2563eb44',
      'editorGutter.background': '#0e1116',
      'editorWidget.background': '#141821',
      'editorWidget.border': '#252d3d',
      'diffEditor.insertedTextBackground': '#16a34a26',
      'diffEditor.removedTextBackground': '#dc262626',
    },
  });

  loader.config({ monaco });
}
