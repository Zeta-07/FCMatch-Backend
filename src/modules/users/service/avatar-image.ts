import {
  optimizeImage,
  IMAGE_MAX_BYTES,
  type AvatarCrop,
} from '../../../shared/storage/image-processing.js';

export const AVATAR_MAX_BYTES = IMAGE_MAX_BYTES;
export function validateAvatar(bytes: Buffer, mime: string, crop?: AvatarCrop) {
  return optimizeImage(bytes, mime, 'avatar', crop);
}
