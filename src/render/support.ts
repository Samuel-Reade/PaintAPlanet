/** What this browser can draw with. */
export type Graphics = 'none' | 'software' | 'hardware';

/** Names that renderers without a graphics chip give themselves. */
const SOFTWARE = /swiftshader|llvmpipe|softpipe|software|basic render/i;

/**
 * The renderer needs WebGL 2. Old browsers lack it, some computers have it
 * turned off, and some have no graphics chip and imitate one, which is slow.
 */
function detect(): Graphics {
  // With this option a browser refuses if drawing would be slow. Not every browser tells.
  if (rendererName({ failIfMajorPerformanceCaveat: true }) === undefined) {
    return rendererName({}) === undefined ? 'none' : 'software';
  }
  return SOFTWARE.test(rendererName({})!) ? 'software' : 'hardware';
}

/** Undefined if no such renderer can be opened. */
function rendererName(options: WebGLContextAttributes): string | undefined {
  const gl = document.createElement('canvas').getContext('webgl2', options);
  if (!gl) return undefined;
  const name = String(gl.getParameter(gl.RENDERER));
  // Firefox says it plainly. The others only do when asked through an extension.
  const details = name.startsWith('WebKit') ? gl.getExtension('WEBGL_debug_renderer_info') : null;
  return details ? String(gl.getParameter(details.UNMASKED_RENDERER_WEBGL)) : name;
}

export const graphics = detect();
