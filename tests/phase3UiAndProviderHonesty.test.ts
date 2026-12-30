import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { getAnimationProviderCompatibility } from '../src/utils/animationProviderLabels';
import { CloudGenerationProviderRegistry } from '../backend/animation/cloudProviderLayer';

test('BUG-09: getAnimationProviderCompatibility never mislabels 3D or VFX providers as Raster Visual Only under 2d_skeletal', () => {
  const registry = new CloudGenerationProviderRegistry();
  const providers = registry.listDescriptors();

  const local3d = providers.find((p) => p.providerId === 'local_motion_3d_authoring');
  const fixture3d = providers.find((p) => p.providerId === 'local_test_fixture_3d');
  const cloud3d = providers.find((p) => p.providerId === 'planned_3d_motion_cloud');
  const gemini2d = providers.find((p) => p.providerId === 'gemini_cloud_image');
  const localSkel = providers.find((p) => p.providerId === 'local_skeletal_2d_authoring');
  const vfxCloud = providers.find((p) => p.providerId === 'planned_vfx_cloud');

  assert.ok(local3d && fixture3d && cloud3d && gemini2d && localSkel && vfxCloud);

  // Under 2d_skeletal, 3D and VFX providers must be labeled Unsupported Category (NOT Raster Visual Only!)
  assert.deepEqual(getAnimationProviderCompatibility(local3d, '2d_skeletal'), {
    selectable: false,
    suffix: ' — Unsupported Category',
  });
  assert.deepEqual(getAnimationProviderCompatibility(fixture3d, '2d_skeletal'), {
    selectable: false,
    suffix: ' — Unsupported Category',
  });
  assert.deepEqual(getAnimationProviderCompatibility(cloud3d, '2d_skeletal'), {
    selectable: false,
    suffix: ' — Unsupported Category',
  });
  assert.deepEqual(getAnimationProviderCompatibility(vfxCloud, '2d_skeletal'), {
    selectable: false,
    suffix: ' — Unsupported Category',
  });

  // Under 2d_skeletal, a 2D raster image provider IS accurately labeled Raster Visual Only
  assert.deepEqual(getAnimationProviderCompatibility(gemini2d, '2d_skeletal'), {
    selectable: false,
    suffix: ' — Raster Visual Only (No Structured Rig)',
  });

  // Under 2d_skeletal, deterministic 2D skeletal authoring IS selectable with empty suffix
  assert.deepEqual(getAnimationProviderCompatibility(localSkel, '2d_skeletal'), {
    selectable: true,
    suffix: '',
  });

  // Under 3d_character, local 3D providers are selectable, cloud 3D is Blocked (Missing Credentials), and 2D providers are Unsupported Category
  assert.deepEqual(getAnimationProviderCompatibility(local3d, '3d_character'), {
    selectable: true,
    suffix: '',
  });
  assert.deepEqual(getAnimationProviderCompatibility(cloud3d, '3d_character'), {
    selectable: false,
    suffix: ' — Blocked (Missing Credentials)',
  });
  assert.deepEqual(getAnimationProviderCompatibility(localSkel, '3d_character'), {
    selectable: false,
    suffix: ' — Unsupported Category',
  });
});

test('BUG-09: AnimationStudioWorkspace has no stale contradictory copy claiming 3D Character is Planned / Not yet implemented', () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'src/components/AnimationStudioWorkspace.tsx'), 'utf-8');
  assert.doesNotMatch(
    src,
    /3D Character and VFX & Environment remain honestly marked Planned/,
    'Stale contradictory copy claiming 3D Character is Planned must be removed',
  );
  assert.match(src, /getAnimationProviderCompatibility\(p, animationType\)/);
});

test('BUG-05: LeftSidebar distinguishes unsearched typed queries from searched zero-match results and resets on project switch', () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'src/components/LeftSidebar.tsx'), 'utf-8');
  assert.match(src, /hasSearchedCode/);
  assert.match(src, /codeSearchError/);
  assert.match(src, /Press Enter or click Find to search project scripts\./);
  assert.match(src, /\[activeProject\?\.id\]/);
});

test('BUG-06: Modals reset stale state on open and lock ConfirmDeleteModal and TextPromptModal against duplicate execution', () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'src/components/Modals.tsx'), 'utf-8');
  assert.match(src, /if \(open\) \{\s*setName\(''\);/);
  assert.match(src, /if \(open\) \{\s*setValue\(initialValue\);/);
  assert.match(src, /const \[deleting, setDeleting\] = useState\(false\);/);
  assert.match(src, /Deleting\.\.\./);
  assert.match(src, /Working\.\.\./);
});

test('BUG-07: BottomPanel activity actor filters are visible on standard desktop widths without hidden 2xl:flex', () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'src/components/BottomPanel.tsx'), 'utf-8');
  assert.doesNotMatch(src, /hidden 2xl:flex/);
  assert.match(src, /aria-label="Filter activity log by actor"/);
});
