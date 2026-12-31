import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { APP_VERSION, APP_VERSION_TAG } from '../shared/workspaceCapabilities';
import { SQLITE_MIGRATION_RANGE_LABEL } from '../shared/migrationRegistry';
import { GUIDE_SECTIONS, GUIDE_VERSION } from '../src/components/HelpDocumentationWorkspace';

const USER_GUIDE_PATH = path.resolve(process.cwd(), 'docs/USER_GUIDE.md');

test('Help Completeness 1: Authoritative version parity across app, in-app Help, and docs/USER_GUIDE.md', () => {
  assert.equal(GUIDE_VERSION, APP_VERSION_TAG);
  assert.equal(GUIDE_VERSION, `v${APP_VERSION}`);

  const md = fs.readFileSync(USER_GUIDE_PATH, 'utf-8');
  assert.match(md, new RegExp(`\\*\\*Documentation Version:\\*\\* \`${APP_VERSION_TAG}\``));
  assert.doesNotMatch(md, /v1\.8\.0/);
});

test('Help Completeness 2: All operational chapters (A..O), tutorials (1..15), glossary, and troubleshooting exist in exact order', () => {
  const chapters = GUIDE_SECTIONS.filter((s) => s.category === 'chapters').map((s) => s.id);
  assert.deepEqual(chapters, [
    'chapter-a',
    'chapter-b',
    'chapter-c',
    'chapter-d',
    'chapter-e',
    'chapter-f',
    'chapter-g',
    'chapter-h',
    'chapter-i',
    'chapter-j',
    'chapter-k',
    'chapter-l',
    'chapter-m',
    'chapter-n',
    'chapter-o',
  ]);

  const tutorials = GUIDE_SECTIONS.filter((s) => s.category === 'tutorials').map((s) => s.id);
  assert.deepEqual(tutorials, [
    'tutorial-1',
    'tutorial-2',
    'tutorial-3',
    'tutorial-4',
    'tutorial-5',
    'tutorial-6',
    'tutorial-7',
    'tutorial-8',
    'tutorial-9',
    'tutorial-10',
    'tutorial-11',
    'tutorial-12',
    'tutorial-13',
    'tutorial-14',
    'tutorial-15',
  ]);

  const referenceIds = GUIDE_SECTIONS.filter((s) => s.category === 'reference').map((s) => s.id);
  assert.deepEqual(referenceIds, ['glossary', 'troubleshooting']);
});

test('Help Completeness 3: Every ContextualHelp helpTopicId referenced across src/components resolves to a real Help section', () => {
  const componentsDir = path.resolve(process.cwd(), 'src/components');
  const sectionIds = new Set(GUIDE_SECTIONS.map((s) => s.id));
  const files = fs.readdirSync(componentsDir).filter((f) => f.endsWith('.tsx'));

  let checkedLinks = 0;
  for (const file of files) {
    const src = fs.readFileSync(path.join(componentsDir, file), 'utf-8');
    const matches = src.matchAll(/helpTopicId=["']([^"']+)["']/g);
    for (const m of matches) {
      const targetId = m[1];
      assert.ok(
        sectionIds.has(targetId),
        `ContextualHelp link helpTopicId="${targetId}" in ${file} must exist in GUIDE_SECTIONS`,
      );
      checkedLinks += 1;
    }
  }
  assert.ok(checkedLinks >= 10, `Expected at least 10 ContextualHelp topic links verified, got ${checkedLinks}`);
});

test('Help Completeness 4: Dedicated Chapter N & docs/USER_GUIDE.md thoroughly document Native Unity CLI and Optional Unity Pipeline safety rules', () => {
  const chapterN = GUIDE_SECTIONS.find((s) => s.id === 'chapter-n');
  assert.ok(chapterN, 'Chapter N (Native Unity CLI & Optional Unity Pipeline) must exist');

  const inAppText = JSON.stringify(chapterN);
  const md = fs.readFileSync(USER_GUIDE_PATH, 'utf-8');

  const requiredPatterns = [
    /--no-cloud/,
    /--bare/,
    /com\.unity\.pipeline/,
    /0\.8\.0/,
    /6000\.0|Unity 6\.0/i,
    /127\.0\.0\.1/,
    /unity command script eval/,
    /permanently disabled/i,
    /Packages\/manifest\.json/,
    /ProjectSettings\/ProjectVersion\.txt/,
    /GAMEDEV_UNITY_CLI_BIN/,
    /UNITY_CLI_PATH/,
    /unity auth login/,
    /Refresh Unity Diagnostics/,
    /Run Unity Build/,
    /Run Edit Mode Tests/,
    /Install com\.unity\.pipeline/,
    /RBAC_REVIEWER_READ_ONLY/,
    /ORCA_UNITY_EXECUTION_FORBIDDEN/,
    /GAMEDEV_GEMINI_ISOLATED_SETTINGS/,
    /Assets\/Editor/,
    /Edit Mode/i,
    /Play Mode/i,
    /NUnit/i,
    /overwrite/i,
    /unity --help/,
    /unity --version/,
    /experimental/i,
    /legacy.*Hub CLI/i,
  ];

  for (const pattern of requiredPatterns) {
    assert.match(inAppText, pattern, `In-app Chapter N must document ${pattern}`);
    assert.match(md, pattern, `docs/USER_GUIDE.md must document ${pattern}`);
  }

  // Ensure outdated Phase 4.0 inaccuracies do NOT reappear
  const forbiddenOutdatedPatterns = [
    /Open in Matching Editor/,
    /Run Approved Build/,
    /unity project create --path/,
    /--test-platform editmode/,
    /unity command list --format json/,
    /blocked by default/i,
  ];
  for (const pattern of forbiddenOutdatedPatterns) {
    assert.doesNotMatch(inAppText, pattern, `In-app Chapter N must not contain outdated claim ${pattern}`);
    assert.doesNotMatch(md, pattern, `docs/USER_GUIDE.md must not contain outdated claim ${pattern}`);
  }
});

test('Help Completeness 5: Every major workspace section, modal, glossary, and troubleshooting area is documented in both Help and docs/USER_GUIDE.md', () => {
  const allInApp = JSON.stringify(GUIDE_SECTIONS);
  const md = fs.readFileSync(USER_GUIDE_PATH, 'utf-8');

  const requiredTopics = [
    /Register Project/i,
    /Project Explorer|Explorer/i,
    /Monaco|Ctrl\+S/i,
    /Gemini Agent/i,
    /Execution Mode/i,
    /Approval/i,
    /Snapshot|Recovery/i,
    /Git/i,
    /Team/i,
    /Art Direction|Art Bible/i,
    /Animation Studio|Animation Art Studio/i,
    /Token Benchmark/i,
    /Native Unity CLI/i,
    /Confirm Destructive Action/i,
    new RegExp(SQLITE_MIGRATION_RANGE_LABEL),
    /Glossary/i,
    /Troubleshooting/i,
  ];

  for (const pattern of requiredTopics) {
    assert.match(allInApp, pattern, `In-app HelpDocumentationWorkspace must cover ${pattern}`);
    assert.match(md, pattern, `docs/USER_GUIDE.md must cover ${pattern}`);
  }
  assert.doesNotMatch(allInApp, /Migrations 001–012/, 'In-app Help must not retain stale Migrations 001–012 text');
  assert.doesNotMatch(md, /Migrations 001–012/, 'docs/USER_GUIDE.md must not retain stale Migrations 001–012 text');
});

test('Help Completeness 6: Truthfulness guard — planned/deferred features are never labeled Available', () => {
  const roadmap = GUIDE_SECTIONS.find((s) => s.category === 'roadmap');
  assert.ok(roadmap, 'Planned roadmap section must exist');
  assert.equal(roadmap.availability, 'Planned / Not yet implemented');

  const roadmapText = JSON.stringify(roadmap);
  assert.match(roadmapText, /VFX & Environment/i);
  assert.match(roadmapText, /Suite D.*Blender/i);
  assert.match(roadmapText, /Desktop Auto-Updater Signed Production Releases/i);
  assert.match(roadmapText, /Unsigned QA Build/i);

  const md = fs.readFileSync(USER_GUIDE_PATH, 'utf-8');
  assert.match(md, /VFX & Environment Animation.*Planned \/ Not yet implemented/i);
  assert.match(md, /Desktop Auto-Updater \(Windows 11\).*Available with limitations/i);
  assert.match(md, /Unsigned QA Build/i);
  assert.match(md, /Suite D.*Blender.*Deferred/i);
});
