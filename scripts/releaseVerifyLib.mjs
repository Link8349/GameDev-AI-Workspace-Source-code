import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const SEMVER_CORE_RE = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/;

/**
 * Validates that a Git release tag matches package.json version (e.g. v1.2.1 === 1.2.1)
 * and identifies whether the version is a prerelease.
 * @param {{ gitRef: string, packageVersion: string }} input
 */
export function validateReleaseTagAgainstPackage(input) {
  const pkgVersion = String(input.packageVersion ?? '').trim();
  if (!SEMVER_CORE_RE.test(pkgVersion)) {
    return {
      ok: false,
      isTagBuild: false,
      isPrerelease: false,
      expectedTag: null,
      actualTag: null,
      error: `package.json version "${pkgVersion}" is not valid SemVer (expected X.Y.Z or X.Y.Z-prerelease).`,
    };
  }

  const ref = String(input.gitRef ?? '').trim();
  const isPrerelease = pkgVersion.includes('-');
  const expectedTag = `v${pkgVersion}`;

  if (!ref.startsWith('refs/tags/')) {
    return {
      ok: true,
      isTagBuild: false,
      isPrerelease,
      expectedTag,
      actualTag: null,
      error: null,
    };
  }

  const actualTag = ref.slice('refs/tags/'.length);
  if (actualTag !== expectedTag) {
    return {
      ok: false,
      isTagBuild: true,
      isPrerelease,
      expectedTag,
      actualTag,
      error: `Git tag "${actualTag}" does not match package.json version "${pkgVersion}" (expected "${expectedTag}"). Update package.json and re-tag so electron-updater does not enter an update loop.`,
    };
  }

  return {
    ok: true,
    isTagBuild: true,
    isPrerelease,
    expectedTag,
    actualTag,
    error: null,
  };
}

/**
 * Parses key top-level fields from electron-builder's generated latest.yml.
 * @param {string} content
 */
export function parseLatestYml(content) {
  const lines = String(content ?? '').split(/\r?\n/);
  let version = null;
  let installerPath = null;
  let sha512 = null;
  let releaseDate = null;

  for (const rawLine of lines) {
    const versionMatch = /^version:\s*['"]?([^'"\s]+)['"]?\s*$/.exec(rawLine);
    if (versionMatch && !version) {
      version = versionMatch[1].trim();
      continue;
    }
    const pathMatch = /^path:\s*['"]?(.+?)['"]?\s*$/.exec(rawLine);
    if (pathMatch && !installerPath) {
      installerPath = pathMatch[1].trim();
      continue;
    }
    const shaMatch = /^sha512:\s*['"]?([A-Za-z0-9+/=]+)['"]?\s*$/.exec(rawLine);
    if (shaMatch && !sha512) {
      sha512 = shaMatch[1].trim();
      continue;
    }
    const dateMatch = /^releaseDate:\s*['"]?([^'"]+)['"]?\s*$/.exec(rawLine);
    if (dateMatch && !releaseDate) {
      releaseDate = dateMatch[1].trim();
      continue;
    }
  }

  return { version, installerPath, sha512, releaseDate };
}

/**
 * Computes base64 SHA-512 (matching electron-builder latest.yml) and hex SHA-256 for a file.
 * @param {string} filePath
 */
export function hashFileDigests(filePath) {
  const buf = fs.readFileSync(filePath);
  const sha512Base64 = crypto.createHash('sha512').update(buf).digest('base64');
  const sha256Hex = crypto.createHash('sha256').update(buf).digest('hex');
  return {
    bytes: buf.length,
    sha512Base64,
    sha256Hex,
  };
}

/**
 * Verifies all Windows 11 auto-update artifacts in releaseDir before publishing to GitHub Releases.
 * @param {{ releaseDir: string, expectedVersion: string }} input
 */
export function verifyWindowsReleaseArtifacts(input) {
  const errors = [];
  const releaseDir = input.releaseDir;
  const expectedVersion = String(input.expectedVersion ?? '').trim();

  const expectedSetupName = `GameDev-AI-Workspace-Setup-${expectedVersion}.exe`;
  const expectedBlockmapName = `${expectedSetupName}.blockmap`;
  const expectedPortableName = `GameDev-AI-Workspace-Portable-${expectedVersion}.exe`;
  const latestYmlPath = path.join(releaseDir, 'latest.yml');
  const setupPath = path.join(releaseDir, expectedSetupName);
  const blockmapPath = path.join(releaseDir, expectedBlockmapName);
  const portablePath = path.join(releaseDir, expectedPortableName);

  const requiredFiles = [
    ['latest.yml', latestYmlPath],
    [expectedSetupName, setupPath],
    [expectedBlockmapName, blockmapPath],
    [expectedPortableName, portablePath],
  ];

  for (const [label, filePath] of requiredFiles) {
    if (!fs.existsSync(filePath)) {
      errors.push(`Missing required release artifact: ${label}`);
    } else if (fs.statSync(filePath).size <= 0) {
      errors.push(`Release artifact is empty (0 bytes): ${label}`);
    }
  }

  let latestMeta = null;
  let setupDigests = null;
  const checksumLines = [];

  if (fs.existsSync(latestYmlPath) && fs.statSync(latestYmlPath).size > 0) {
    const rawYml = fs.readFileSync(latestYmlPath, 'utf-8');
    latestMeta = parseLatestYml(rawYml);
    if (latestMeta.version !== expectedVersion) {
      errors.push(
        `latest.yml version "${latestMeta.version ?? 'missing'}" does not match expected "${expectedVersion}".`,
      );
    }
    if (latestMeta.installerPath !== expectedSetupName) {
      errors.push(
        `latest.yml path "${latestMeta.installerPath ?? 'missing'}" does not match expected "${expectedSetupName}".`,
      );
    }
    if (!latestMeta.sha512) {
      errors.push('latest.yml is missing a valid sha512 digest.');
    }
  }

  if (fs.existsSync(setupPath) && fs.statSync(setupPath).size > 0) {
    setupDigests = hashFileDigests(setupPath);
    if (latestMeta?.sha512 && setupDigests.sha512Base64 !== latestMeta.sha512) {
      errors.push(
        `SHA-512 mismatch between ${expectedSetupName} and latest.yml (integrity check failed).`,
      );
    }
  }

  if (errors.length === 0) {
    const filesToHash = [
      expectedSetupName,
      expectedBlockmapName,
      expectedPortableName,
      'latest.yml',
    ];
    for (const fileName of filesToHash) {
      const digests = hashFileDigests(path.join(releaseDir, fileName));
      checksumLines.push(`${digests.sha256Hex}  ${fileName}`);
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    expectedSetupName,
    expectedBlockmapName,
    expectedPortableName,
    latestMeta,
    checksumLines,
  };
}

/**
 * Extracts a version-specific section from CHANGELOG.md (e.g. "## [1.2.1] - ...") if present.
 * @param {string} changelogContent
 * @param {string} version
 * @returns {string | null}
 */
export function extractChangelogSection(changelogContent, version) {
  const cleanVer = String(version ?? '').trim().replace(/^v/i, '');
  if (!cleanVer) return null;
  const escaped = cleanVer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const headingRe = new RegExp(`^##\\s+\\[?v?${escaped}\\]?(?:\\s+-.*)?$`, 'm');
  const match = headingRe.exec(changelogContent);
  if (!match) return null;

  const startIndex = match.index + match[0].length;
  const remainder = changelogContent.slice(startIndex);
  const nextHeadingIdx = remainder.search(/\r?\n##\s+/);
  const sectionBody = (nextHeadingIdx === -1 ? remainder : remainder.slice(0, nextHeadingIdx)).trim();
  return sectionBody.length > 0 ? sectionBody : null;
}

/**
 * Builds truthful Markdown release notes for GitHub Releases, disclosing code-signing status.
 * @param {{ version: string, changelogBody: string | null, signed: boolean, setupFileName: string, portableFileName: string }} input
 */
export function buildReleaseNotesMarkdown(input) {
  const signingBlock = input.signed
    ? '**Code Signing:** Windows Authenticode signed.'
    : '**Code Signing:** Unsigned QA release (no Windows Authenticode certificate configured yet). Windows SmartScreen may prompt for confirmation when installing.';

  const changesBlock = input.changelogBody
    ? input.changelogBody
    : `- Windows 11 desktop release \`v${input.version}\`. See commit history for full changes.`;

  return [
    `# GameDev AI Workspace v${input.version}`,
    '',
    '## Windows 11 Downloads',
    `- **Installer (Recommended — supports automatic differential updates):** \`${input.setupFileName}\``,
    `- **Portable (No installation — manual updates via GitHub Releases):** \`${input.portableFileName}\``,
    '- **Integrity Verification:** `SHA256SUMS.txt` and `latest.yml` / `.blockmap` updater metadata are attached to this release.',
    '',
    signingBlock,
    '',
    '## What Changed',
    changesBlock,
    '',
  ].join('\n');
}
