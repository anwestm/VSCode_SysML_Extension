/**
 * Naming helpers for `sysml/model` elements across sysml-v2-lsp versions.
 *
 * From sysml-v2-lsp 0.33, an anonymous element (`part : Engine;`,
 * `connect a.p to b.p;`) has an empty `name`, a `displayName` to show, and a
 * `symbolId` that tells it apart from other anonymous siblings.
 */

/** The text to show for an element. */
export function displayNameOf(element: { displayName: string }): string {
    return element.displayName;
}
