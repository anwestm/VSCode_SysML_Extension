/**
 * Which diagram a `sysmlv2-view` fence shows, drawn with the document-style
 * pipeline (src/diagram): the same notation and stylesheets as the diagram
 * tabs.
 *
 * `view` is, in order of precedence:
 * - the name of a view usage in the model (qualified, `Pkg::overview`, when
 *   two share a name);
 * - the name of an element with a standard view (a package, part, action or
 *   state), which shows that view (Table 34);
 * - a standard view definition: `GeneralView` shows the whole file;
 *   `InterconnectionView`, `ActionFlowView` and `StateTransitionView` the
 *   first part, action or state that has something inside it.
 * Without `view`, the General View of the whole file.
 *
 * The fence's `model` file chooses where to look first; the model is the
 * workspace's (diagram/host/workspaceModel.ts), so types and views declared in
 * other files resolve as they do in the diagram tabs.
 */

import { ModelIndex, type ModelElement } from '../diagram/model/modelIndex';
import { buildDiagramGraph } from '../diagram/pipeline';
import type { QualifiedNames } from '../diagram/views/shortNames';
import { hasOwnDecomposition } from '../diagram/views/decomposition';
import type { DiagramGraph } from '../diagram/core/graph';
import type { LayoutDirection, LayoutSpacing, PortLabels } from '../diagram/core/layoutOptions';
import { declaredViews, defaultViewKind, standardView, type ViewKind, type ViewSpec } from '../diagram/views/viewSpec';
import type { SysMLModelResult, SysMLModelScope } from 'sysml-v2-lsp';

const KINDS: Readonly<Record<string, ViewKind>> = {
    GeneralView: 'general', InterconnectionView: 'interconnection',
    ActionFlowView: 'actionFlow', StateTransitionView: 'stateTransition',
};

/** Standard views the document-style pipeline does not draw yet. */
const NOT_YET = ['SequenceView', 'CaseView', 'GridView', 'BrowserView', 'GeometryView'];

/**
 * The view a fence names. With `uri`, the fence's model file: names declared
 * there win over the same names in other files, and the whole-file view shows
 * that file's top-level elements.
 */
export function markdownView(index: ModelIndex, view: string | undefined, fileName = 'model', uri?: string): ViewSpec {
    const inFile = <T>(matches: readonly T[], idOf: (match: T) => string): readonly T[] => {
        if (uri === undefined) return matches;
        const own = matches.filter(match => index.isDeclaredIn(idOf(match), uri));
        return own.length ? own : matches;
    };
    const name = view?.replace(/^StandardViewDefinitions::/, '').trim();
    if (!name || name === 'GeneralView') return wholeFile(index, fileName, uri);
    const declared = declaredViews(index);
    const usage = declared.find(spec => spec.id === name)
        ?? unique(inFile(declared.filter(spec => spec.name === name), spec => spec.id), name, 'view usages');
    if (usage) return usage;
    const element = index.get(name)
        ?? unique(inFile([...index.all()].filter(e => e.name === name && defaultViewKind(e)), e => e.id), name, 'elements');
    const own = element && standardView(index, element);
    if (own) return own;
    const kind = KINDS[name];
    if (kind) {
        const candidates = inFile([...index.all()].filter(e => defaultViewKind(e) === kind), e => e.id);
        const first = candidates.find(e => hasOwnDecomposition(index, e)) ?? candidates[0];
        const spec = first && standardView(index, first);
        if (spec) return spec;
        throw new Error(`The model has nothing to show in a ${name}.`);
    }
    if (NOT_YET.includes(name)) throw new Error(`${name} is not supported yet: use GeneralView, InterconnectionView, ActionFlowView, StateTransitionView, or a view in the model.`);
    throw new Error(`View not found: ${name}`);
}

/** The diagram graph for a fence, ready for the preview script to lay out and draw. */
export interface MarkdownGraphOptions {
    readonly qualifiedNames?: QualifiedNames;
    readonly direction?: LayoutDirection;
    readonly spacing?: LayoutSpacing;
    /** Rows per compartment before an ellipsis row; 0: all. */
    readonly maxRows?: number;
    readonly wrap?: boolean;
    readonly pack?: boolean;
    readonly aspectRatio?: number;
    readonly portLabels?: PortLabels;
}

/** What the diagrams use of a file's `sysml/model`: elements, relationships, and errors to mark. */
export const FENCE_SCOPES: SysMLModelScope[] = ['elements', 'relationships', 'diagnostics'];

/**
 * A fence's model, as the preview caches it: the model file's own snapshot (for
 * the size limits) and the model to draw from. `stamp` tells models apart when
 * the cache compares them (as JSON).
 */
export interface FenceModel {
    readonly model: SysMLModelResult;
    readonly index: ModelIndex;
    readonly stamp: number;
}

const stamps = new WeakMap<ModelIndex, number>();
let nextStamp = 0;

export function fenceModel(workspace: ModelIndex | undefined, model: SysMLModelResult, uri: string): FenceModel {
    const index = fenceIndex(workspace, model, uri);
    let stamp = stamps.get(index);
    if (stamp === undefined) stamps.set(index, stamp = ++nextStamp);
    const value = { model, index, stamp };
    // The cache compares values as JSON: the model and the stamp, not the index's internals.
    return Object.defineProperty(value, 'toJSON', { value: () => ({ model, stamp }), enumerable: false });
}

/**
 * The model a fence in `uri` draws from: the workspace model, or the file on
 * its own when the workspace model does not have it (a file in a directory
 * `sysml.scan.skipDirectories` skips).
 */
export function fenceIndex(workspace: ModelIndex | undefined, model: SysMLModelResult, uri: string): ModelIndex {
    return workspace?.declaresIn(uri) ? workspace : new ModelIndex(model, [uri]);
}

export function markdownGraph(
    index: ModelIndex, uri: string, view: string | undefined, options: MarkdownGraphOptions = {},
): { graph: DiagramGraph; title: string } {
    const fileName = decodeURIComponent(uri.split('/').pop() ?? 'model');
    const spec = markdownView(index, view, fileName, uri);
    return { graph: buildDiagramGraph(index, spec, {
        showInherited: true, maxRows: options.maxRows ?? 0, qualifiedNames: options.qualifiedNames, direction: options.direction, spacing: options.spacing,
        wrap: options.wrap, pack: options.pack, aspectRatio: options.aspectRatio, portLabels: options.portLabels,
    }), title: spec.name };
}

function unique<T>(matches: readonly T[], name: string, what: string): T | undefined {
    if (matches.length > 1) throw new Error(`${matches.length} ${what} are named ${name}: qualify the name, e.g. Package::${name}.`);
    return matches[0];
}

/** A General View of everything in the file: its package's, or of all its top-level elements. */
function wholeFile(index: ModelIndex, fileName: string, uri?: string): ViewSpec {
    const roots = uri === undefined ? index.roots : index.roots.filter(root => index.isDeclaredIn(root.id, uri));
    if (roots.length === 1 && roots[0].kind.endsWith('package')) {
        const own = standardView(index, roots[0]);
        if (own) return own;
    }
    return {
        id: 'markdown:general',
        name: fileName.replace(/\.(sysml|kerml)$/i, ''),
        kind: 'general',
        exposes: roots.map((root: ModelElement) => root.kind.endsWith('package')
            ? { text: `${root.id}::*`, mode: 'members' as const, targetId: root.id }
            : { text: root.id, mode: 'element' as const, targetId: root.id }),
        filters: [],
        automatic: false,
    };
}
