import pkg from '../package.json';

/**
 * Single authoritative application version derived directly from package.json.
 * Used by Help & Documentation, Runtime Guide, and build verification tests so
 * displayed version numbers never drift from the packaged build version.
 */
export const APP_VERSION: string = pkg.version;
export const APP_VERSION_TAG = `v${APP_VERSION}`;

export interface WorkspaceFeatureStatus {
  id: string;
  label: string;
  status: 'active' | 'limited' | 'planned' | 'requires_credentials';
  detail: string;
}

/**
 * Authoritative runtime capability summary shared across Art Direction & Animation Studio UI
 * so status indicators never contradict implemented features or falsely claim cloud generation is active.
 */
export const ART_ANIMATION_CAPABILITIES: readonly WorkspaceFeatureStatus[] = [
  {
    id: '2d_frame_by_frame',
    label: '2D Frame Animation',
    status: 'active',
    detail: 'Local deterministic PNG processing, spritesheet packing, timeline player, and frame revisions.',
  },
  {
    id: '2d_skeletal',
    label: '2D Skeletal Animation',
    status: 'active',
    detail: 'Layered RGBA parts, acyclic bone hierarchy, joint constraints, and Canvas bone overlay editor.',
  },
  {
    id: '3d_character',
    label: '3D Character Animation',
    status: 'active',
    detail: 'Unity Humanoid & Generic 3D rigs, root motion profiles, FK orbit preview, and retargeting checks.',
  },
  {
    id: 'vfx_environment',
    label: 'VFX & Environment',
    status: 'planned',
    detail: 'Represented in architecture and roadmap; backend returns 501 ANIMATION_TYPE_NOT_IMPLEMENTED.',
  },
  {
    id: 'cloud_generation',
    label: 'Cloud Image/Motion Generation',
    status: 'requires_credentials',
    detail: 'Requires configured external provider API credentials; inactive without credentials.',
  },
] as const;

export function buildArtDirectionStatusSummary(): {
  badgeText: string;
  tooltip: string;
} {
  const active = ART_ANIMATION_CAPABILITIES.filter((c) => c.status === 'active').map((c) =>
    c.label.replace(' Animation', ''),
  );
  const planned = ART_ANIMATION_CAPABILITIES.filter((c) => c.status === 'planned').map((c) => c.label);
  return {
    badgeText: `Animation Studio: ${active.join(', ')} Active · ${planned.join(', ')} Planned · Cloud Needs Key`,
    tooltip: ART_ANIMATION_CAPABILITIES.map((c) => `${c.label} (${c.status}): ${c.detail}`).join(' | '),
  };
}
