/**
 * The `sysml.diagrams.*` settings, read and validated in one place for the
 * diagram panels, the live diagram, exports and Markdown previews.
 */

import * as vscode from 'vscode';
import {
    clampAspectRatio, DEFAULT_LAYOUT_DIRECTION, DEFAULT_LAYOUT_SPACING, DEFAULT_PORT_LABELS, layoutDirectionOr, layoutSpacingOr,
    PAGE_ASPECT_RATIO, portLabelsOr, type LayoutDirection, type LayoutSpacing, type PortLabels,
} from './core/layoutOptions';
import type { GraphOptions } from './pipeline';

export type DiagramTheme = 'document' | 'omg-spec' | 'dark' | 'auto';

export interface DiagramSettings {
    readonly theme: DiagramTheme;
    readonly stylesheet: string;
    readonly lineJumps: boolean;
    readonly showInherited: boolean;
    /** How a loop's body is drawn in the Action Flow View. */
    readonly actionBodies: 'graphical' | 'textual';
    /** Grid that dragged nodes snap to, in px; 0 for none. */
    readonly snapGrid: number;
    /** `short`: names in diagrams without their namespaces. */
    readonly qualifiedNames: 'full' | 'short';
    /** Default direction of the layout; a view's own choice (toolbar) wins. */
    readonly layoutDirection: LayoutDirection;
    readonly spacing: LayoutSpacing;
    /** Rows per compartment before an ellipsis row; 0: all. */
    readonly maxCompartmentRows: number;
    readonly wrapLongFlows: boolean;
    readonly packUnconnected: boolean;
    /** Width over height that wrapping and packing aim for. */
    readonly aspectRatio: number;
    /** Where port names are drawn; a view's own choice (toolbar) wins. */
    readonly portLabels: PortLabels;
}

/** The settings keys under `sysml.diagrams` that change how diagrams are built or laid out. */
export const GRAPH_SETTING_KEYS: readonly string[] = [
    'lineJumps', 'showInheritedFeatures', 'snapGrid', 'actionBodies', 'qualifiedNames', 'layoutDirection', 'spacing',
    'maxCompartmentRows', 'wrapLongFlows', 'packUnconnected', 'aspectRatio', 'portLabels',
];

/** Read `sysml.diagrams.*`, with every value checked and the defaults where it is missing or wrong. */
export function readDiagramSettings(): DiagramSettings {
    const config = vscode.workspace.getConfiguration('sysml.diagrams');
    return {
        theme: config.get<DiagramTheme>('theme', 'document'),
        stylesheet: config.get<string>('stylesheet', '').trim(),
        lineJumps: config.get<boolean>('lineJumps', true),
        showInherited: config.get<boolean>('showInheritedFeatures', true),
        actionBodies: config.get<string>('actionBodies', 'graphical') === 'textual' ? 'textual' : 'graphical',
        snapGrid: Math.max(0, config.get<number>('snapGrid', 10)),
        qualifiedNames: config.get<string>('qualifiedNames', 'short') === 'full' ? 'full' : 'short',
        layoutDirection: layoutDirectionOr(config.get<string>('layoutDirection', DEFAULT_LAYOUT_DIRECTION)),
        spacing: layoutSpacingOr(config.get<string>('spacing', DEFAULT_LAYOUT_SPACING)),
        maxCompartmentRows: Math.max(0, Math.floor(config.get<number>('maxCompartmentRows', 0) || 0)),
        wrapLongFlows: config.get<boolean>('wrapLongFlows', false) === true,
        packUnconnected: config.get<boolean>('packUnconnected', true) !== false,
        aspectRatio: clampAspectRatio(config.get<number>('aspectRatio', PAGE_ASPECT_RATIO)),
        portLabels: portLabelsOr(config.get<string>('portLabels', DEFAULT_PORT_LABELS)),
    };
}

/** The graph options the settings give (diagram panels, live diagram, exports). */
export function graphOptionsOf(settings: DiagramSettings): GraphOptions {
    return {
        showInherited: settings.showInherited, maxRows: settings.maxCompartmentRows, actionBodies: settings.actionBodies,
        qualifiedNames: settings.qualifiedNames, direction: settings.layoutDirection, spacing: settings.spacing,
        wrap: settings.wrapLongFlows, pack: settings.packUnconnected, aspectRatio: settings.aspectRatio,
        portLabels: settings.portLabels,
    };
}
