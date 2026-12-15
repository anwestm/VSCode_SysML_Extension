/**
 * The items of the Model tree: an element of the model the diagrams use
 * (`ModelElement`, from `ModelIndex`), a file of it, and an element's
 * properties and relationships as the language server resolves them.
 */
import * as vscode from 'vscode';
import type { ModelElement, ModelIndex, ModelRef } from '../diagram/model/modelIndex';

/** A range of the language server's (`RangeDTO`) as a VS Code range. */
function rangeOf(range: NonNullable<ModelElement['range']>): vscode.Range {
    return new vscode.Range(range.start.line, range.start.character, range.end.line, range.end.character);
}

/** Where an element is declared: in `uri` when given (a file of a namespace split over files), else its first declaration. */
export function declarationOf(index: ModelIndex, element: ModelElement, uri?: string): { uri: vscode.Uri; range: vscode.Range } | undefined {
    const declaration = uri !== undefined ? index.declarationsOf(element.id).find(d => d.uri === uri) : undefined;
    const at = declaration ?? (element.uri && element.range ? { uri: element.uri, range: element.range } : undefined);
    return at && { uri: vscode.Uri.parse(at.uri), range: rangeOf(at.range) };
}

/** The modifiers an element is declared with, as keywords. */
function modifiersOf(element: ModelElement): string[] {
    return [
        element.isAbstract ? 'abstract' : '', element.isVariation ? 'variation' : '', element.isReference ? 'ref' : '',
        element.isEnd ? 'end' : '', element.isDerived ? 'derived' : '', element.isConstant ? 'constant' : '',
        element.isOrdered ? 'ordered' : '', element.isNonunique ? 'nonunique' : '',
    ].filter(Boolean);
}

/** The relationships an element declares, as written, with the element each names when the language server resolves it. */
function relationshipsOf(element: ModelElement): { kind: string; ref: ModelRef }[] {
    return [
        ...element.types.map(ref => ({ kind: element.conjugated ? 'typing (conjugated)' : 'typing', ref })),
        ...element.specializes.map(ref => ({ kind: 'specializes', ref })),
        ...element.subsets.map(ref => ({ kind: 'subsetting', ref })),
        ...element.redefines.map(ref => ({ kind: 'redefinition', ref })),
        ...element.references.map(ref => ({ kind: 'referenceSubsetting', ref })),
    ];
}

/** The properties of an element worth listing under it. */
function propertiesOf(element: ModelElement): [string, string][] {
    return ([
        ['shortName', element.shortName], ['multiplicity', element.multiplicity], ['direction', element.direction],
        ['value', element.value], ['documentation', element.documentation],
    ] as [string, string | undefined][]).filter((entry): entry is [string, string] => !!entry[1]);
}

export class FileTreeItem extends vscode.TreeItem {
    public readonly itemType = 'file-node';

    constructor(
        public readonly fileUri: vscode.Uri,
        childCount: number,
    ) {
        const fileName = fileUri.fsPath.split('/').pop() || fileUri.toString();
        super(fileName, vscode.TreeItemCollapsibleState.Collapsed);
        this.tooltip = `${fileUri.fsPath} (${childCount} elements)`;
        this.description = `${childCount} elements`;
        this.iconPath = new vscode.ThemeIcon('file');
        this.contextValue = 'sysmlFile';
        this.resourceUri = fileUri;
        this.command = { command: 'vscode.open', title: 'Open File', arguments: [fileUri] };
    }
}

export class ModelTreeItem extends vscode.TreeItem {
    public readonly itemType = 'sysml-element';
    /** The document its declaration is in (in `scopeUri`, when given). */
    public readonly elementUri: vscode.Uri;
    /** Where it is declared in `elementUri`. */
    public readonly elementRange: vscode.Range;

    /**
     * @param element  the model element
     * @param index    the model it is in
     * @param scopeUri show only what is declared in this document (a file's tree)
     * @param inherited shown as a feature its owner inherits (`^name`, Table 4)
     */
    constructor(
        public readonly element: ModelElement,
        index: ModelIndex,
        public readonly scopeUri?: string,
        public readonly inherited = false,
    ) {
        const declaration = declarationOf(index, element, scopeUri);
        const expandable = index.children(element.id).length > 0 || relationshipsOf(element).length > 0
            || propertiesOf(element).length > 0 || index.features(element.id).some(feature => feature.inherited);
        super(element.name || element.displayName, expandable ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
        this.elementUri = declaration?.uri ?? vscode.Uri.parse(element.uri ?? 'untitled:');
        this.elementRange = declaration?.range ?? new vscode.Range(0, 0, 0, 0);

        const typeName = element.types.map(ref => ref.text).join(', ');
        const hasError = index.hasError(element.id);
        // An anonymous element's display name already includes its type (`: Engine[2]`).
        let label = `${inherited ? '^' : ''}${element.name || element.displayName}`;
        if (element.name) {
            if (typeName) label += ` : ${element.conjugated ? '~' : ''}${typeName}`;
            if (element.multiplicity) label += ` [${element.multiplicity}]`;
        }
        this.label = label;

        // The kind as its keyword (`part def`, `perform action`), as a diagram's «keyword» line shows it.
        const description = [element.kind, element.direction ?? '', ...modifiersOf(element),
            element.value !== undefined ? `= ${element.value}` : '', hasError ? '⚠ error' : ''].filter(Boolean);
        this.description = description.join(' · ');

        const tooltip = [`**${element.kind}** \`${element.qualifiedName}\``];
        if (typeName) tooltip.push(`**Type:** ${typeName}`);
        if (element.multiplicity) tooltip.push(`**Multiplicity:** [${element.multiplicity}]`);
        if (element.direction) tooltip.push(`**Direction:** ${element.direction}`);
        if (modifiersOf(element).length) tooltip.push(`**Modifiers:** ${modifiersOf(element).join(' ')}`);
        if (element.value !== undefined) tooltip.push(`**Value:** ${element.value}`);
        if (element.childIds.length) tooltip.push(`**Members:** ${element.childIds.length}`);
        if (inherited) tooltip.push('Inherited from a general type');
        if (hasError) tooltip.push('⚠️ The language server reports an error here.');
        this.tooltip = new vscode.MarkdownString(tooltip.join('\n\n'));

        this.iconPath = hasError
            ? new vscode.ThemeIcon('warning', new vscode.ThemeColor('list.warningForeground'))
            : iconFor(element.kind);
        this.command = { command: 'sysml.jumpToDefinition', title: 'Jump to Definition', arguments: [this.elementUri, this.elementRange] };
        // sysmlPackage / sysmlElement: both have "Open Diagram" (package.json view/item/context).
        this.contextValue = element.kind === 'package' || element.kind === 'library package' ? 'sysmlPackage' : 'sysmlElement';
    }

    /** What is listed under it: its members (declared in `scopeUri`, when given), inherited features, properties and relationships. */
    children(index: ModelIndex): vscode.TreeItem[] {
        const members = index.children(this.element.id)
            .filter(child => this.scopeUri === undefined || index.isDeclaredIn(child.id, this.scopeUri))
            .map(child => new ModelTreeItem(child, index, this.scopeUri));
        const inherited = this.inherited ? [] : index.features(this.element.id)
            .filter(feature => feature.inherited)
            .map(feature => new ModelTreeItem(feature.element, index, undefined, true));
        const properties = propertiesOf(this.element).map(([key, value]) => new PropertyTreeItem(key, value, this));
        const relationships = relationshipsOf(this.element).map(({ kind, ref }) =>
            new RelationshipTreeItem(kind, ref, this, ref.id ? index.get(ref.id) : undefined, index));
        return [...members, ...inherited, ...properties, ...relationships];
    }
}

export class PropertyTreeItem extends vscode.TreeItem {
    public readonly itemType = 'property';

    constructor(
        public readonly key: string,
        public readonly value: string,
        parent: ModelTreeItem,
    ) {
        super(`${key}: ${value}`, vscode.TreeItemCollapsibleState.None);
        this.tooltip = `Property: ${key} = ${value}`;
        this.iconPath = new vscode.ThemeIcon('symbol-property');
        this.contextValue = 'property';
        this.command = { command: 'sysml.jumpToDefinition', title: 'Jump to Parent Definition', arguments: [parent.elementUri, parent.elementRange] };
    }
}

export class RelationshipTreeItem extends vscode.TreeItem {
    public readonly itemType = 'relationship';

    /** A relationship as written; it opens the element it names when the language server resolves it, else its owner. */
    constructor(
        public readonly kind: string,
        public readonly ref: ModelRef,
        parent: ModelTreeItem,
        target: ModelElement | undefined,
        index: ModelIndex,
    ) {
        super(`${kind}: ${ref.text}`, vscode.TreeItemCollapsibleState.None);
        this.tooltip = `${kind} relationship from ${parent.element.qualifiedName} to ${target?.qualifiedName ?? `${ref.text} (not in the model)`}`;
        this.description = target ? undefined : 'unresolved';
        this.iconPath = new vscode.ThemeIcon(RELATIONSHIP_ICONS[kind] ?? 'arrow-right');
        this.contextValue = 'relationship';
        const at = target && declarationOf(index, target);
        this.command = { command: 'sysml.jumpToDefinition', title: target ? 'Jump to Target' : 'Jump to Parent Definition',
            arguments: at ? [at.uri, at.range] : [parent.elementUri, parent.elementRange] };
    }
}

const RELATIONSHIP_ICONS: Readonly<Record<string, string>> = {
    specializes: 'arrow-up', redefinition: 'replace', subsetting: 'symbol-namespace', referenceSubsetting: 'references',
    typing: 'symbol-class', 'typing (conjugated)': 'symbol-interface',
};

const ICONS: Readonly<Record<string, string>> = {
    package: 'package', 'library package': 'package', part: 'symbol-class', port: 'symbol-interface', action: 'symbol-method',
    state: 'symbol-enum', requirement: 'checklist', 'use case': 'person', constraint: 'lock', attribute: 'symbol-property',
    ref: 'references', connection: 'link', interface: 'symbol-interface', 'flow def': 'link', flow: 'arrow-both',
    item: 'symbol-struct', enum: 'symbol-enum', view: 'eye', metadata: 'tag', comment: 'comment', doc: 'book',
};

function iconFor(kind: string): vscode.ThemeIcon {
    return new vscode.ThemeIcon(ICONS[kind] ?? ICONS[kind.replace(/ def$/, '')] ?? 'symbol-misc');
}
