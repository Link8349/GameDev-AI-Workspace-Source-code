import * as monaco from 'monaco-editor/editor/editor.api.js';
import '@monaco-esm/base/browser/ui/codicons/codicon/codicon.css';
import '@monaco-esm/base/browser/ui/codicons/codicon/codicon-modifiers.css';
import 'monaco-editor/editor/browser/coreCommands.js';
import 'monaco-editor/editor/browser/widget/codeEditor/codeEditorWidget.js';
import 'monaco-editor/editor/browser/widget/diffEditor/diffEditor.contribution.js';
import 'monaco-editor/editor/contrib/diffEditorBreadcrumbs/browser/contribution.js';
import 'monaco-editor/editor/contrib/bracketMatching/browser/bracketMatching.js';
import 'monaco-editor/editor/contrib/clipboard/browser/clipboard.js';
import 'monaco-editor/editor/contrib/comment/browser/comment.js';
import 'monaco-editor/editor/contrib/contextmenu/browser/contextmenu.js';
import 'monaco-editor/editor/contrib/cursorUndo/browser/cursorUndo.js';
import 'monaco-editor/editor/contrib/dnd/browser/dnd.js';
import 'monaco-editor/editor/contrib/find/browser/findController.js';
import 'monaco-editor/features/find/register.js';
import 'monaco-editor/editor/contrib/folding/browser/folding.js';
import 'monaco-editor/editor/contrib/fontZoom/browser/fontZoom.js';
import 'monaco-editor/editor/contrib/indentation/browser/indentation.js';
import 'monaco-editor/editor/contrib/lineSelection/browser/lineSelection.js';
import 'monaco-editor/editor/contrib/linesOperations/browser/linesOperations.js';
import 'monaco-editor/editor/contrib/links/browser/links.js';
import 'monaco-editor/editor/contrib/longLinesHelper/browser/longLinesHelper.js';
import 'monaco-editor/editor/contrib/multicursor/browser/multicursor.js';
import 'monaco-editor/editor/contrib/readOnlyMessage/browser/contribution.js';
import 'monaco-editor/editor/contrib/smartSelect/browser/smartSelect.js';
import 'monaco-editor/editor/contrib/stickyScroll/browser/stickyScrollContribution.js';
import 'monaco-editor/editor/contrib/wordHighlighter/browser/wordHighlighter.js';
import 'monaco-editor/editor/contrib/wordOperations/browser/wordOperations.js';
import 'monaco-editor/editor/contrib/wordPartOperations/browser/wordPartOperations.js';
import 'monaco-editor/editor/contrib/hover/browser/hoverContribution.js';
import 'monaco-editor/editor/contrib/gotoError/browser/gotoError.js';
import 'monaco-editor/editor/contrib/unicodeHighlighter/browser/unicodeHighlighter.js';
import 'monaco-editor/editor/contrib/unusualLineTerminators/browser/unusualLineTerminators.js';
import 'monaco-editor/editor/contrib/tokenization/browser/tokenization.js';
import 'monaco-editor/editor/contrib/structuralDiff/common/structuralDiff.contribution.js';
import 'monaco-editor/editor/common/standaloneStrings.js';
import 'monaco-editor/editor/standalone/browser/quickAccess/standaloneGotoLineQuickAccess.js';
import 'monaco-editor/editor/standalone/browser/quickAccess/standaloneCommandsQuickAccess.js';
// Required basic language definitions (tiny lazy stubs; no language-service workers emitted)
import 'monaco-editor/languages/definitions/csharp/register.js';
import 'monaco-editor/languages/definitions/cpp/register.js';
import 'monaco-editor/languages/definitions/javascript/register.js';
import 'monaco-editor/languages/definitions/typescript/register.js';
import 'monaco-editor/languages/definitions/yaml/register.js';
import 'monaco-editor/languages/definitions/xml/register.js';
import 'monaco-editor/languages/definitions/markdown/register.js';
import 'monaco-editor/languages/definitions/html/register.js';
import 'monaco-editor/languages/definitions/css/register.js';
import 'monaco-editor/languages/definitions/python/register.js';
import 'monaco-editor/languages/definitions/shell/register.js';
import 'monaco-editor/languages/definitions/ini/register.js';
import 'monaco-editor/languages/definitions/wgsl/register.js';
// Lightweight JSON tokenizer only (Strategy E — no json.worker / jsonMode / schema service)
import { createTokenizationSupport as createJsonTokenizationSupport } from 'monaco-editor/languages/features/json/tokenization.js';
// Real local Monaco editor worker bundled via Vite 8 / Rolldown (no inert Blob worker, no CDN)
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker';
import { loader } from '@monaco-editor/react';
import {
  disposeEditorModelsExcept as disposeExceptHelper,
  disposeModelByPath as disposeByPathHelper,
} from './monacoModelLifecycle';

export const REQUIRED_MONACO_LANGUAGES = [
  'csharp',
  'cpp',
  'javascript',
  'typescript',
  'json',
  'yaml',
  'xml',
  'markdown',
  'css',
  'html',
  'python',
  'shell',
  'ini',
  'plaintext',
] as const;

const JSON_RICH_EDIT_CONFIG: monaco.languages.LanguageConfiguration = {
  wordPattern: /(-?\d*\.\d\w*)|([^\[\{\]\}\:\"\,\s]+)/g,
  comments: {
    lineComment: '//',
    blockComment: ['/*', '*/'],
  },
  brackets: [
    ['{', '}'],
    ['[', ']'],
  ],
  autoClosingPairs: [
    { open: '{', close: '}', notIn: ['string'] },
    { open: '[', close: ']', notIn: ['string'] },
    { open: '"', close: '"', notIn: ['string'] },
  ],
};

let configured = false;

/**
 * Synchronously and idempotently configures Monaco Editor with:
 * - Selective Monaco 0.58 core + required languages (no unused ts/css/html/json workers)
 * - Lightweight JSON tokenizer + bracket/folding configuration
 * - Real locally bundled editor.worker.js so DiffEditor computeDiff() works properly
 * - gamedev-dark theme and loader.config({ monaco }) to guarantee zero CDN script injection
 */
export function ensureMonacoConfigured(): void {
  if (configured) return;
  configured = true;

  const g = globalThis as unknown as {
    MonacoEnvironment?: { getWorker: (_moduleId: string, _label: string) => Worker };
  };
  if (!g.MonacoEnvironment) {
    g.MonacoEnvironment = {
      getWorker(): Worker {
        return new EditorWorker();
      },
    };
  }

  const alreadyHasJson = monaco.languages.getLanguages().some((l) => l.id === 'json');
  if (!alreadyHasJson) {
    monaco.languages.register({
      id: 'json',
      extensions: ['.json', '.asmdef', '.asmref', '.uproject'],
      aliases: ['JSON', 'json'],
      mimetypes: ['application/json'],
    });
  }
  monaco.languages.onLanguage('json', () => {
    monaco.languages.setTokensProvider('json', createJsonTokenizationSupport(true));
    monaco.languages.setLanguageConfiguration('json', JSON_RICH_EDIT_CONFIG);
  });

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

export function isMonacoConfigured(): boolean {
  return configured;
}

export function disposeEditorModelByPath(relativePath: string): boolean {
  return disposeByPathHelper(monaco, relativePath);
}

export function disposeEditorModelsExcept(keepPaths: ReadonlySet<string>): number {
  return disposeExceptHelper(monaco, keepPaths);
}

export function getMonacoModelDiagnostics(): { count: number; uris: string[] } {
  const models = monaco.editor.getModels().filter((m) => !m.isDisposed());
  return {
    count: models.length,
    uris: models.map((m) => m.uri.toString()),
  };
}

export { monaco };
