/**
 * The diagram commands: opening, exporting and navigating diagrams, the
 * layout actions of a diagram's context menu, and opening the diagram of an
 * element from the Model tree, Impact Analysis or the Properties view.
 */

import * as vscode from 'vscode';
import { isModelDocument } from '../../modelLanguage';
import type { ModelElement, ModelIndex } from '../model/modelIndex';
import { buildDiagramGraph } from '../pipeline';
import { ARRANGE_ACTIONS } from '../protocol';
import { graphOptionsOf } from '../settings';
import type { CatalogNode } from '../views/viewCatalog';
import { drillTargets, liveViewFor } from '../views/decomposition';
import { automaticView, automaticViewElementId, declaredViews, parseViewId, VIEW_KIND_TITLES, type ViewSpec } from '../views/viewSpec';
import { createView, type CreateViewTarget } from './codeActions';
import type { DiagramHost } from './diagramHost';
import { DiagramPanel, panelTitle, pickViewKind } from './diagramPanel';
import type { DiagramTreeProvider } from './diagramTree';
import { loadIndex, openLive, ownerChain, toggleFollowing } from './liveDiagram';
import { SvgRenderer } from './svgRenderer';

/** Register the diagram commands; `restyleAll` applies the current theme and stylesheets to every open diagram. */
export function registerDiagramCommands(host: DiagramHost, tree: DiagramTreeProvider, restyleAll: () => void): vscode.Disposable[] {
    return [
        vscode.commands.registerCommand('sysml.diagrams.open', async (viewId?: string) => {
            if (typeof viewId === 'string' && viewId) {
                DiagramPanel.open(host, viewId);
                return;
            }
            const index = await loadIndex(host);
            if (!index) return;
            const picked = await pickView(index);
            if (picked) DiagramPanel.open(host, picked.id);
        }),
        vscode.commands.registerCommand('sysml.diagrams.openLive', () => openLive(host)),
        vscode.commands.registerCommand('sysml.diagrams.toggleFollow', () => toggleFollowing(host)),
        vscode.commands.registerCommand('sysml.diagrams.exportSvg', () => exportActive('svg')),
        vscode.commands.registerCommand('sysml.diagrams.exportPng', () => exportActive('png')),
        vscode.commands.registerCommand('sysml.diagrams.reload', async () => {
            host.model.invalidate();
            restyleAll();
        }),
        vscode.commands.registerCommand('sysml.diagrams.refreshTree', () => {
            host.model.invalidate();
            tree.refresh();
        }),
        vscode.commands.registerCommand('sysml.diagrams.back', () => DiagramPanel.activePanel?.goBack()),
        vscode.commands.registerCommand('sysml.diagrams.forward', () => DiagramPanel.activePanel?.goForward()),
        vscode.commands.registerCommand('sysml.diagrams.openToSide', (node?: CatalogNode) => {
            if (node?.viewId) DiagramPanel.open(host, node.viewId, vscode.ViewColumn.Beside);
        }),
        vscode.commands.registerCommand('sysml.diagrams.revealSource', async (node?: CatalogNode) => {
            const index = node?.elementId ? await loadIndex(host) : undefined;
            const element = index?.get(node?.elementId);
            if (element) await showSource(element);
        }),
        // From the diagram's context menu (webview/context: its data-vscode-context) or the command palette.
        vscode.commands.registerCommand('sysml.diagrams.resetLayout', () => DiagramPanel.activePanel?.resetLayout()),
        // Navigating a large model (views/decomposition.ts), from a node's context menu.
        vscode.commands.registerCommand('sysml.diagrams.openDefinitionDiagram', (context?: { elementId?: string }) => {
            if (context?.elementId) DiagramPanel.activePanel?.openFor(context.elementId, 'definition');
        }),
        vscode.commands.registerCommand('sysml.diagrams.openElementDiagram', (context?: { elementId?: string }) => {
            if (context?.elementId) DiagramPanel.activePanel?.openFor(context.elementId, 'usage');
        }),
        vscode.commands.registerCommand('sysml.diagrams.showUsages', (context?: { elementId?: string }) => {
            if (context?.elementId) void DiagramPanel.activePanel?.showUsages(context.elementId);
        }),
        // Show a diagram as another kind: from the tree, a node's context menu, or the palette (the active diagram's element).
        vscode.commands.registerCommand('sysml.diagrams.showAs', async (target?: { elementId?: string; viewId?: string }) => {
            const panel = DiagramPanel.activePanel;
            // A node of the active diagram (its context menu), or the active diagram's element.
            if (!target || (panel && target.elementId && !('children' in target))) {
                await panel?.pickShowAs(target?.elementId);
                return;
            }
            const index = target.elementId ? await loadIndex(host) : undefined;
            const element = index?.get(target.elementId);
            if (!index || !element) return;
            const current = target.viewId ? parseViewId(index, target.viewId)?.kind : undefined;
            const kind = await pickViewKind(index, element, current);
            const view = kind && automaticView(index, element, kind);
            if (!kind || !view) return;
            await host.chooseViewKind(element, kind);
            DiagramPanel.open(host, view.id);
        }),
        vscode.commands.registerCommand('sysml.diagrams.resetNodePosition', (context?: { nodeId?: string }) => {
            if (context?.nodeId) void DiagramPanel.activePanel?.resetLayout(context.nodeId);
        }),
        // Fine-tuning the layout by hand (layout/layoutEdits.ts), from the diagram's context menu.
        vscode.commands.registerCommand('sysml.diagrams.hideElement', (context?: DiagramMenuContext) => {
            const ids = hideTargets(context);
            if (ids.length) void DiagramPanel.activePanel?.hide(ids);
        }),
        vscode.commands.registerCommand('sysml.diagrams.showHidden', () => DiagramPanel.activePanel?.showHidden()),
        vscode.commands.registerCommand('sysml.diagrams.resetRoute', (context?: DiagramMenuContext) => {
            if (context?.edgeId) void DiagramPanel.activePanel?.unpin({ edgeId: context.edgeId });
        }),
        vscode.commands.registerCommand('sysml.diagrams.resetLabel', (context?: DiagramMenuContext) => {
            if (context?.labelKey) void DiagramPanel.activePanel?.unpin({ labelKey: context.labelKey });
        }),
        vscode.commands.registerCommand('sysml.diagrams.undoLayout', () => DiagramPanel.activePanel?.undoLayout()),
        vscode.commands.registerCommand('sysml.diagrams.redoLayout', () => DiagramPanel.activePanel?.redoLayout()),
        ...ARRANGE_ACTIONS.map(action => vscode.commands.registerCommand(`sysml.diagrams.arrange.${action}`, () => DiagramPanel.activePanel?.arrange(action))),
        vscode.commands.registerCommand('sysml.diagrams.createView', (target?: CatalogNode | CreateViewTarget) => createView(host, target)),
        // From the Model tree: the element's diagram, else the diagram of the nearest owner that has one.
        vscode.commands.registerCommand('sysml.diagrams.openForElement', (item?: ModelTreeTarget) => openForElement(host, item)),
        vscode.commands.registerCommand('sysml.diagrams.exportAll', () => exportAll(host)),
        // From the analysis panels: the diagram an element appears in (its own owner's), with it selected.
        vscode.commands.registerCommand('sysml.diagrams.showElement', (elementId?: string) => showElement(host, elementId)),
    ];
}

async function showSource(element: ModelElement): Promise<void> {
    if (!element.uri || !element.range) return;
    const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(element.uri));
    const start = new vscode.Position(element.range.start.line, element.range.start.character);
    await vscode.window.showTextDocument(document, { selection: new vscode.Range(start, start) });
}

/** What a diagram's context menu passes: the data-vscode-context of what was clicked and of the diagram. */
interface DiagramMenuContext {
    readonly nodeId?: string;
    readonly edgeId?: string;
    readonly labelKey?: string;
    readonly sysmlSelection?: readonly string[];
}

/** Hiding a node that is selected hides the whole selection; otherwise just what was clicked. */
export function hideTargets(context: DiagramMenuContext | undefined): string[] {
    if (!context) return [];
    if (context.nodeId) {
        const selection = context.sysmlSelection ?? [];
        return selection.includes(context.nodeId) ? [...selection] : [context.nodeId];
    }
    return context.edgeId ? [context.edgeId] : [];
}

/** A Model tree item (explorer/modelTreeItem.ts ModelTreeItem): an element of the model, by its id. */
interface ModelTreeTarget {
    readonly element?: { readonly id: string };
}

async function openForElement(host: DiagramHost, item: ModelTreeTarget | undefined): Promise<void> {
    if (!item?.element) return;
    const index = await loadIndex(host);
    if (!index) return;
    const element = index.get(item.element.id);
    if (!element) {
        vscode.window.showInformationMessage('This element is not in the diagram model yet: save the file and try again.');
        return;
    }
    const view = element.kind === 'view' ? liveViewFor(index, element) : drillTargets(index, element).usage ?? liveViewFor(index, element);
    if (!view) {
        vscode.window.showInformationMessage(`No diagram shows ${element.name || element.displayName}.`);
        return;
    }
    const panel = DiagramPanel.open(host, view.id);
    panel.revealAfterRenderOf(ownerChain(index, element));
}

/** Open the diagram an element is drawn in, the live diagram's choice for it, with the element selected. */
async function showElement(host: DiagramHost, elementId: string | undefined): Promise<void> {
    const index = elementId ? await loadIndex(host) : undefined;
    const element = index?.get(elementId);
    if (!index || !element) return;
    const view = liveViewFor(index, element);
    if (!view) {
        vscode.window.showInformationMessage(`No diagram shows ${element.name || element.displayName}.`);
        return;
    }
    DiagramPanel.open(host, view.id).revealAfterRenderOf(ownerChain(index, element));
}

/**
 * Export All Diagrams: every view declared in the model as an SVG file with
 * the current theme, the user stylesheet and the positions placed by hand.
 */
async function exportAll(host: DiagramHost): Promise<void> {
    const index = await loadIndex(host);
    if (!index) return;
    const views = declaredViews(index);
    if (!views.length) {
        vscode.window.showInformationMessage('The model declares no views. Create one with SysML: Create View… first.');
        return;
    }
    const folders = await vscode.window.showOpenDialog({
        canSelectFiles: false, canSelectFolders: true, canSelectMany: false,
        openLabel: 'Export Here', title: `Export ${views.length} diagram${views.length === 1 ? '' : 's'} as SVG`,
        defaultUri: vscode.workspace.workspaceFolders?.[0]?.uri,
    });
    const folder = folders?.[0];
    if (!folder) return;
    const settings = host.settings();
    let written = 0;
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Exporting diagrams', cancellable: true }, async (progress, token) => {
        const renderer = new SvgRenderer(host.extensionUri, 60_000, () => host.styles());
        token.onCancellationRequested(() => renderer.dispose());
        const used = new Set<string>();
        try {
            for (const view of views) {
                if (token.isCancellationRequested) break;
                progress.report({ message: view.name, increment: 100 / views.length });
                const graph = buildDiagramGraph(index, view, graphOptionsOf(settings));
                const file = host.layouts.fileFor(index, view.id);
                const positions = file ? await host.layouts.positions(file, view.id) : undefined;
                const svg = await renderer.render(graph, { ...(positions ? { positions } : {}), lineJumps: settings.lineJumps });
                let name = view.name.replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '') || 'diagram';
                for (let n = 2; used.has(name.toLowerCase()); n++) name = `${name}_${n}`;
                used.add(name.toLowerCase());
                await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(folder, `${name}.svg`), new globalThis.TextEncoder().encode(svg));
                written++;
            }
        } finally {
            renderer.dispose();
        }
    });
    if (written) {
        const action = await vscode.window.showInformationMessage(`Exported ${written} diagram${written === 1 ? '' : 's'} to ${folder.fsPath}.`, 'Reveal');
        if (action === 'Reveal') void vscode.commands.executeCommand('revealFileInOS', folder);
    }
}

function exportActive(format: 'svg' | 'png'): void {
    const panel = DiagramPanel.activePanel;
    if (!panel) {
        vscode.window.showInformationMessage('Open a SysML diagram first (SysML: Open Diagram).');
        return;
    }
    panel.requestExport(format);
}

interface ViewPick extends vscode.QuickPickItem {
    readonly id: string;
}

/**
 * Views to choose from: the view usages declared in the model, then the
 * automatic views (Table 34) of the elements in the active document.
 */
async function pickView(index: ModelIndex): Promise<ViewSpec | undefined> {
    const declared = declaredViews(index);
    const activeUri = vscode.window.activeTextEditor && isModelDocument(vscode.window.activeTextEditor.document)
        ? vscode.window.activeTextEditor.document.uri.toString() : undefined;
    const automatic: ViewSpec[] = [];
    const visit = (element: ModelElement, depth: number): void => {
        if (depth > 3) return;
        if (!activeUri || element.uri === activeUri) {
            const view = automaticView(index, element);
            if (view) automatic.push(view);
        }
        for (const child of index.children(element.id)) {
            if (child.kind === 'package' || child.isDefinition || /^(part|action|state)$/.test(child.kind)) visit(child, depth + 1);
        }
    };
    for (const root of index.roots) visit(root, 0);

    const items: (ViewPick | vscode.QuickPickItem)[] = [];
    if (declared.length) {
        items.push({ label: 'Views in the model', kind: vscode.QuickPickItemKind.Separator });
        for (const view of declared) {
            items.push({ id: view.id, label: `$(symbol-class) ${view.name}`, description: VIEW_KIND_TITLES[view.kind], detail: view.exposes.map(e => `expose ${e.text}`).join(', ') });
        }
    }
    if (automatic.length) {
        items.push({ label: activeUri ? 'Automatic views (active file)' : 'Automatic views', kind: vscode.QuickPickItemKind.Separator });
        for (const view of automatic) {
            items.push({ id: view.id, label: `$(type-hierarchy) ${panelTitle(view)}`, description: automaticViewElementId(view.id) });
        }
    }
    if (!items.length) {
        vscode.window.showInformationMessage('No views found. Declare a view, e.g. view overview : GeneralView { expose MyPackage::*; }');
        return undefined;
    }
    const picked = await vscode.window.showQuickPick(items, { placeHolder: 'Open a SysML diagram', matchOnDescription: true, matchOnDetail: true });
    if (!picked || !('id' in picked)) return undefined;
    return [...declared, ...automatic].find(view => view.id === picked.id);
}
