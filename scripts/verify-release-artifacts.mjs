import fs from 'node:fs';
import path from 'node:path';
import {
  buildReleaseNotesMarkdown,
  extractChangelogSection,
  verifyWindowsReleaseArtifacts,
} from './releaseVerifyLib.mjs';

const rootDir = process.cwd();
const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf-8'));
const releaseDir = path.join(rootDir, 'release');
const signed = process.env.RELEASE_CODE_SIGNED === 'true';

const verification = verifyWindowsReleaseArtifacts({
  releaseDir,
  expectedVersion: pkg.version,
});

if (!verification.ok) {
  console.error('[release-artifact-check] FAILED:');
  for (const err of verification.errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

// Write SHA256SUMS.txt
const checksumsPath = path.join(releaseDir, 'SHA256SUMS.txt');
fs.writeFileSync(checksumsPath, `${verification.checksumLines.join('\n')}\n`, 'utf-8');

// Extract matching CHANGELOG.md section or version-specific README_UPDATE file
let changelogBody = null;
const changelogPath = path.join(rootDir, 'CHANGELOG.md');
if (fs.existsSync(changelogPath)) {
  changelogBody = extractChangelogSection(fs.readFileSync(changelogPath, 'utf-8'), pkg.version);
}
if (!changelogBody) {
  const versionReadmePath = path.join(rootDir, `README_UPDATE_v${pkg.version}.md`);
  if (fs.existsSync(versionReadmePath)) {
    changelogBody = fs.readFileSync(versionReadmePath, 'utf-8').trim();
  }
}

const releaseNotes = buildReleaseNotesMarkdown({
  version: pkg.version,
  changelogBody,
  signed,
  setupFileName: verification.expectedSetupName,
  portableFileName: verification.expectedPortableName,
});

const releaseNotesPath = path.join(releaseDir, 'RELEASE_NOTES.md');
fs.writeFileSync(releaseNotesPath, releaseNotes, 'utf-8');

console.log(
  `[release-artifact-check] OK: verified latest.yml, ${verification.expectedSetupName}, ${verification.expectedBlockmapName}, ${verification.expectedPortableName}, SHA256SUMS.txt, and RELEASE_NOTES.md (signed=${signed}).`,
);
