import { z } from "zod";

const itemId = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/);
const text = z.strictObject({
  id: itemId,
  component: z.literal("Text"),
  text: z.string().trim().min(1).max(1200),
});
const layout = z.strictObject({
  id: z.literal("root"),
  component: z.enum(["Row", "Column"]),
  children: z.array(itemId).min(1).max(8),
});

/** A single-message A2UI 1.0 surface. Only literal text and one layout are supported. */
export const ChatSurface = z
  .strictObject({
    version: z.literal("1.0"),
    createSurface: z.strictObject({
      surfaceId: itemId,
      catalogId: z.literal("urn:gbot:chat:1"),
      components: z
        .array(z.discriminatedUnion("component", [layout, text]))
        .min(2)
        .max(9),
    }),
  })
  .refine(({ createSurface: { components } }) => {
    const root = components.find((c) => c.component !== "Text");
    const ids = new Set(components.map((c) => c.id));
    return (
      root !== undefined &&
      ids.size === components.length &&
      root.children.length === ids.size - 1 &&
      new Set(root.children).size === root.children.length &&
      root.children.every((id) => id !== "root" && ids.has(id))
    );
  }, "The root must reference every text component exactly once.");

export type ChatSurface = z.infer<typeof ChatSurface>;

export function chatSurfaceLayout(surface: ChatSurface) {
  const components = surface.createSurface.components;
  const root = components.find((c) => c.component !== "Text")!;
  const texts = new Map(
    components.flatMap((c) => (c.component === "Text" ? [[c.id, c.text] as const] : [])),
  );
  return {
    horizontal: root.component === "Row",
    items: root.children.map((id) => ({ id, text: texts.get(id)! })),
  };
}
