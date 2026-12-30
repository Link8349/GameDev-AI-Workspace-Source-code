import fs from 'node:fs';
import path from 'node:path';
import { validateReleaseTagAgainstPackage } from './releaseVerifyLib.mjs';

const pkgPath = path.join(process.cwd(), 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
const gitRef = process.env.GITHUB_REF || '';

const result = validateReleaseTagAgainstPackage({
  gitRef,
  packageVersion: pkg.version,
});

if (!result.ok) {
  console.error(`[release-tag-check] FAILED: ${result.error}`);
  process.exit(1);
}

const githubOutput = process.env.GITHUB_OUTPUT;
if (githubOutput) {
  const lines = [
    `version=${pkg.version}`,
    `tag=${result.actualTag || result.expectedTag}`,
    `is_tag_build=${result.isTagBuild ? 'true' : 'false'}`,
    `is_prerelease=${result.isPrerelease ? 'true' : 'false'}`,
  ];
  fs.appendFileSync(githubOutput, `${lines.join('\n')}\n`, 'utf-8');
}

console.log(
  `[release-tag-check] OK: version=${pkg.version}, ref=${gitRef || '(local)'}, tagBuild=${result.isTagBuild}, prerelease=${result.isPrerelease}`,
);
