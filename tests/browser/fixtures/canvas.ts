import { AnnotationCanvas, type CanvasCallbacks } from "../../../src/editor/canvas";
import { fitMagnifiers, type Annotation, type Magnifier } from "../../../src/editor/model";

export { default as Konva } from "konva";
export { spanRect } from "../../../src/editor/model";

const callbacks: CanvasCallbacks = {
  onBackgroundClick() {},
  onSelect() {},
  onTranslate() {},
  onUpdate() {},
  onEditText() {},
  onDraw() {},
};

export const area = { x: 0, y: 0, width: 200, height: 100 };
export const secret = { x: 64, y: 43, width: 20, height: 19 };
export const lens: Magnifier = {
  kind: "magnifier", id: "lens", x: 80, y: 50, radius: 25,
  size: "xl", color: "#212121", zoom: 2, blurOutside: false,
};

export function createEditor(secretColor = "#d52234", background = "#d5c7e1") {
  const picture = document.createElement("canvas");
  picture.width = area.width;
  picture.height = area.height;
  const ctx = picture.getContext("2d")!;
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, area.width, area.height);
  ctx.fillStyle = secretColor;
  ctx.fillRect(secret.x, secret.y, secret.width, secret.height);
  const editor = new AnnotationCanvas(document.querySelector<HTMLDivElement>("#canvas")!, picture, 2, callbacks);
  editor.fit(150, 100);
  return editor;
}

export async function decode(png: Blob): Promise<ImageData> {
  const url = URL.createObjectURL(png);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(image, 0, 0);
    return ctx.getImageData(0, 0, canvas.width, canvas.height);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function pixels(editor: AnnotationCanvas, annotations: Annotation[]) {
  editor.render(fitMagnifiers(annotations, area), null);
  return decode(await editor.exportPng());
}
