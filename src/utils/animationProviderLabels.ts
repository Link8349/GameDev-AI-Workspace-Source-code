import type { AnimationType, CloudGenerationProviderDescriptor } from '../../shared/types';

export interface ProviderCompatibilityLabel {
  selectable: boolean;
  suffix: string;
}

/**
 * Pure helper computing truthful dropdown compatibility and suffix labels for
 * Animation Studio generation providers. Prevents 3D motion or VFX providers
 * from being mislabeled as "Raster Visual Only" when inspecting 2D Skeletal.
 */
export function getAnimationProviderCompatibility(
  provider: Pick<
    CloudGenerationProviderDescriptor,
    | 'supportedAnimationTypes'
    | 'supportsStructuredSkeletalRig'
    | 'supportsStructured3DMotion'
    | 'availability'
  >,
  animationType: AnimationType,
): ProviderCompatibilityLabel {
  const supportsType = provider.supportedAnimationTypes.includes(animationType);

  if (!supportsType) {
    if (
      animationType === '2d_skeletal' &&
      provider.supportedAnimationTypes.includes('2d_frame_by_frame') &&
      !provider.supportsStructuredSkeletalRig
    ) {
      return {
        selectable: false,
        suffix: ' — Raster Visual Only (No Structured Rig)',
      };
    }
    return {
      selectable: false,
      suffix: ' — Unsupported Category',
    };
  }

  if (provider.availability === 'BLOCKED_BY_MISSING_CREDENTIALS') {
    return {
      selectable: false,
      suffix: ' — Blocked (Missing Credentials)',
    };
  }

  if (animationType === '2d_skeletal' && !provider.supportsStructuredSkeletalRig) {
    return {
      selectable: false,
      suffix: ' — Raster Visual Only (No Structured Rig)',
    };
  }

  if (animationType === '3d_character' && !provider.supportsStructured3DMotion) {
    return {
      selectable: false,
      suffix: ' — No Structured 3D Motion',
    };
  }

  return { selectable: true, suffix: '' };
}
