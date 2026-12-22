const SIZE = 128;
/** the server caps settings.logoUrl at 100,000 characters. */
const MAX_LENGTH = 100_000;

/**
 * Crops an image to a small square and returns it as a data URL, so a logo lives on the workspace
 * document itself and needs no Storage bucket.
 */
export async function toLogoDataUrl(file: File): Promise<string> {
  const image = await createImageBitmap(file).catch(() => {
    throw new Error("That file isn't an image we can read. Use PNG, JPG or WebP.");
  });
  const side = Math.min(image.width, image.height);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  canvas.getContext('2d')!.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, SIZE, SIZE);
  image.close();
  const url = canvas.toDataURL('image/png');
  if (url.length > MAX_LENGTH) throw new Error('That image is too detailed for a logo. Try a simpler one.');
  return url;
}
