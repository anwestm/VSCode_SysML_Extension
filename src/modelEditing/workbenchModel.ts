/**
 * The Model Workbench's model: the elements and the satisfy, verify and
 * dependency relationships of the model the diagrams use (`ModelIndex`),
 * each with where its declaration is in the source text, which edits need.
 * Rows and links are identified by the index's ids; a name is looked up only
 * when the user types or pastes one (`elementNamed`).
 */
import type { ModelElement, ModelIndex } from '../diagram/model/modelIndex';
import { checkLimit, internalSafetyLimits } from '../resourceLimits';
import {
    applySourceEdits, editableFields, editDeclaration, insertMembers, insertVerification,
    maskComments,
    parsePaste,
    relationshipDeclaration, requirementDeclaration,
    type EditableFields, type LinkKind,
    type RequirementInput,
    type SourceEdit,
} from './modelEdits';

/** A model document's source text, at the version the model was built from. */
export interface ModelDocument {
    uri: string;
    label: string;
    version: number;
    text: string;
}

/** Where a declaration is in its document's text. */
export interface SourceSpan {
    uri: string;
    start: number;
    end: number;
}

/**
 * A named element of the model as the Workbench shows and edits it: the
 * `ModelElement`'s id, name, qualified name and kind, its owner (the nearest
 * named one), and its first declaration's source span and editable fields.
 */
export interface WorkbenchRow extends SourceSpan {
    /** The element's id in the model (`ModelElement.id`). */
    id: string;
    name: string;
    qualifiedName: string;
    type: string;
    parentId: string;
    fields?: EditableFields;
    documentation: string;
    /** Every declaration whose source is loaded: more than one for a package split over files. */
    declarations: SourceSpan[];
}

/** A satisfy, verify or dependency relationship between two rows (`ModelIndex.links`). */
export interface WorkbenchLink {
    id: string;
    uri: string;
    kind: LinkKind;
    source: string;
    target: string;
    sourceId: string;
    targetId: string;
    /** The statement's span, when it can be removed as a whole. */
    start?: number;
    end?: number;
}

export interface ModelSnapshot {
    documents: ModelDocument[];
    rows: WorkbenchRow[];
    links: WorkbenchLink[];
}

export interface PlannedDocument {
    uri: string;
    version: number;
    edits: SourceEdit[];
}

export type WorkbenchOperation =
    | { kind: 'cells'; cells: { id: string; fields: Partial<EditableFields> }[] }
    | { kind: 'requirements'; uri: string; parentId: string; items: RequirementInput[] }
    | { kind: 'relationship'; linkId?: string; type: LinkKind; sourceId: string; targetId: string }
    | { kind: 'deleteRelationship'; linkId: string }
    | { kind: 'deleteElement'; id: string }
    | { kind: 'paste'; mode: 'requirements' | 'relationships' | 'updates';
        uri: string; parentId: string; text: string };

const fieldNames = ['identifier', 'documentation', 'typeName', 'multiplicity'] as const;
const LINK_KINDS: ReadonlySet<string> = new Set<LinkKind>(['satisfy', 'verify', 'dependency']);

/**
 * The row a name the user typed or pasted names: as a qualified name
 * relative to `scope` and each namespace around it, else from the top
 * level. The only name lookup of the Workbench: typed text has no id.
 */
export function elementNamed(snapshot: ModelSnapshot, reference: string, scope?: WorkbenchRow): WorkbenchRow | undefined {
    const byName = new Map(snapshot.rows.map(row => [row.qualifiedName, row]));
    const segments = scope?.qualifiedName.split('::') ?? [];
    for (; segments.length; segments.pop()) {
        const row = byName.get(`${segments.join('::')}::${reference}`);
        if (row) return row;
    }
    return byName.get(reference);
}

/** The offset each line of `text` starts at. */
function lineOffsets(text: string): number[] {
    const offsets: number[] = [];
    let offset = 0;
    for (const line of text.split('\n')) { offsets.push(offset); offset += line.length + 1; }
    return offsets;
}

/**
 * The rows and links of a model, with their spans in the source of
 * `documents` (the model's files at the versions it was built from).
 */
export function buildSnapshot(index: ModelIndex, documents: ModelDocument[]): ModelSnapshot {
    const sources = new Map(documents.map(document => [document.uri, { document, offsets: lineOffsets(document.text) }]));
    const spanOf = (uri: string | undefined, range: { start: { line: number; character: number }; end: { line: number; character: number } } | undefined): SourceSpan | undefined => {
        const source = uri === undefined ? undefined : sources.get(uri);
        if (!source || !range) return undefined;
        const start = source.offsets[range.start.line] + range.start.character;
        const end = source.offsets[range.end.line] + range.end.character;
        return Number.isInteger(start) && Number.isInteger(end) && end >= start && end <= source.document.text.length
            ? { uri: source.document.uri, start, end } : undefined;
    };
    const rows: WorkbenchRow[] = [];
    // Each named element whose declaration is loaded, under its nearest named owner; an anonymous one is skipped.
    const visit = (elements: readonly ModelElement[], parentId: string): void => {
        for (const element of elements) {
            const declarations = index.declarationsOf(element.id).map(d => spanOf(d.uri, d.range)).filter((d): d is SourceSpan => !!d);
            const [first] = declarations;
            if (!element.name || !first) { visit(index.children(element.id), parentId); continue; }
            const fields = editableFields((sources.get(first.uri)?.document.text ?? '').slice(first.start, first.end));
            rows.push({
                id: element.id, ...first, name: element.name, qualifiedName: element.qualifiedName,
                type: element.kind, parentId, fields, declarations,
                documentation: element.documentation || fields?.documentation || '',
            });
            visit(index.children(element.id), element.id);
        }
    };
    visit(index.roots, '');
    const rowIds = new Set(rows.map(row => row.id));
    const links: WorkbenchLink[] = [];
    const candidates = index.links.filter(link => LINK_KINDS.has(link.kind) && rowIds.has(link.sourceId) && rowIds.has(link.targetId));
    for (const link of candidates) {
        const span = spanOf(link.uri, link.range);
        // Only a statement of one source and one target, without a body, can be removed as a whole.
        const single = link.kind !== 'dependency' || !link.relationshipId
            || candidates.filter(other => other.relationshipId === link.relationshipId).length === 1;
        const statement = span && sources.get(span.uri)?.document.text.slice(span.start, span.end);
        const removable = single && statement !== undefined && statement.trimEnd().endsWith(';')
            && !maskComments(statement).includes('{');
        const source = index.require(link.sourceId);
        const target = index.require(link.targetId);
        links.push({
            id: span ? `${span.uri}@${span.start}` : `semantic-${links.length}`,
            uri: span?.uri ?? source.uri ?? '', kind: link.kind as LinkKind,
            source: source.qualifiedName, target: target.qualifiedName,
            sourceId: source.id, targetId: target.id,
            ...(removable && span ? { start: span.start, end: span.end } : {}),
        });
    }
    return { documents, rows, links };
}

function changedSpan(before: string, after: string, base = 0): SourceEdit | undefined {
    if (before === after) return undefined;
    let start = 0;
    while (start < before.length && start < after.length && before[start] === after[start]) start++;
    let end = before.length;
    let afterEnd = after.length;
    while (end > start && afterEnd > start && before[end - 1] === after[afterEnd - 1]) {
        end--; afterEnd--;
    }
    return { start: base + start, end: base + end,
        expected: before.slice(start, end), text: after.slice(start, afterEnd) };
}

/** Plan validated mutations without applying or saving any document. */
export function planOperation(snapshot: ModelSnapshot, operation: WorkbenchOperation): PlannedDocument[] {
    const plans = new Map<string, PlannedDocument>();
    const pendingMembers = new Map<string, { document: ModelDocument; parent?: WorkbenchRow; members: string[] }>();
    const documentFor = (uri: string) => {
        const document = snapshot.documents.find(candidate => candidate.uri === uri);
        if (!document) throw new Error('Load the destination file before editing it.');
        return document;
    };
    const rowFor = (id: string) => {
        const row = snapshot.rows.find(candidate => candidate.id === id);
        if (!row) throw new Error('Element no longer exists. Refresh and retry.');
        return row;
    };
    const addEdit = (document: ModelDocument, edit?: SourceEdit) => {
        if (!edit) return;
        let plan = plans.get(document.uri);
        if (!plan) {
            plan = { uri: document.uri, version: document.version, edits: [] };
            plans.set(document.uri, plan);
        }
        plan.edits.push(edit);
    };
    const eolFor = (document: ModelDocument) => document.text.includes('\r\n') ? '\r\n' : '\n';
    const addMember = (document: ModelDocument, parent: WorkbenchRow | undefined, member: string) => {
        const key = parent?.id || document.uri;
        const pending = pendingMembers.get(key) || { document, parent, members: [] };
        pending.members.push(member);
        pendingMembers.set(key, pending);
    };
    const deleteLink = (id: string) => {
        const link = snapshot.links.find(candidate => candidate.id === id);
        if (!link || link.start === undefined || link.end === undefined) {
            throw new Error('This relationship uses advanced syntax. Edit it in source.');
        }
        const document = documentFor(link.uri);
        addEdit(document, { start: link.start, end: link.end,
            expected: document.text.slice(link.start, link.end), text: '' });
    };
    const signatures = new Set(snapshot.links.filter(link =>
        operation.kind !== 'relationship' || link.id !== operation.linkId)
        .map(link => `${link.kind}|${link.sourceId}|${link.targetId}`));
    const addLink = (kind: LinkKind, sourceId: string, targetId: string) => {
        const source = rowFor(sourceId);
        const target = rowFor(targetId);
        // The statement names its ends by qualified name: one declared twice (a duplicate name) is ambiguous.
        if ([source, target].some(row => row.type !== 'package' && row.declarations.length > 1)) {
            throw new Error('Relationship endpoints must have unique qualified names.');
        }
        if (kind !== 'dependency' && (!target.type.includes('requirement') || target.type.includes('def'))) {
            throw new Error('Select a requirement usage as the target.');
        }
        if (kind === 'verify' && !source.type.includes('verification')) {
            throw new Error('Verification links must originate from a verification element.');
        }
        if (kind === 'satisfy' && (!source.type.includes('part') || source.type.includes('def'))) {
            throw new Error('Satisfaction links must originate from a part usage.');
        }
        const signature = `${kind}|${source.id}|${target.id}`;
        if (signatures.has(signature)) throw new Error('This relationship already exists.');
        signatures.add(signature);
        const document = documentFor(source.uri);
        let parent: WorkbenchRow | undefined = source;
        if (kind !== 'verify') {
            parent = source.parentId ? rowFor(source.parentId) : undefined;
            while (parent && parent.type !== 'package') parent = parent.parentId ? rowFor(parent.parentId) : undefined;
        }
        addMember(document, parent, relationshipDeclaration(kind, source.qualifiedName, target.qualifiedName));
    };
    const createRequirements = (uri: string, parentId: string, items: RequirementInput[]) => {
        const document = documentFor(uri);
        const package_ = parentId ? rowFor(parentId) : undefined;
        // A package split over files is added to where it is declared in the destination file.
        const declaration = package_?.declarations.find(span => span.uri === uri);
        if (package_ && (!declaration || package_.type !== 'package')) {
            throw new Error('Choose a package in the destination file.');
        }
        const parent = package_ && declaration ? { ...package_, ...declaration } : undefined;
        const names = new Set(snapshot.rows.filter(row => row.parentId === parentId)
            .map(row => row.name));
        const identifiers = new Set(snapshot.rows.filter(row => row.uri === uri)
            .map(row => row.fields?.identifier).filter(Boolean));
        if (!items.length) throw new Error('Create at least one requirement.');
        checkLimit(items.length, internalSafetyLimits.editRows, 'editRows');
        for (const item of items) {
            if (names.has(item.name)) throw new Error(`Name already exists in this scope: ${item.name}`);
            const qualifiedName = parent ? `${parent.qualifiedName}::${item.name}` : item.name;
            if (snapshot.rows.some(row => row.qualifiedName === qualifiedName)) {
                throw new Error(`Name already exists in the loaded model: ${qualifiedName}`);
            }
            if (item.identifier && identifiers.has(item.identifier)) {
                throw new Error(`Identifier already exists in this file: ${item.identifier}`);
            }
            if (item.typeName) {
                const type = elementNamed(snapshot, item.typeName, parent);
                if (!type?.type.includes('requirement') || !type.type.includes('def')) {
                    throw new Error(`Load and select a requirement definition for type: ${item.typeName}`);
                }
            }
            names.add(item.name);
            if (item.identifier) identifiers.add(item.identifier);
            addMember(document, parent, requirementDeclaration(item, eolFor(document)));
        }
    };
    const editCells = (cells: { id: string; fields: Partial<EditableFields> }[]) => {
        const grouped = new Map<string, Partial<EditableFields>>();
        for (const cell of cells) {
            if (Object.keys(cell.fields).some(field => !fieldNames.includes(field as keyof EditableFields))) {
                throw new Error('Unsupported editable column.');
            }
            grouped.set(cell.id, { ...grouped.get(cell.id), ...cell.fields });
        }
        const identifiers = new Map<string, Map<string, string>>();
        for (const row of snapshot.rows) {
            const identifier = grouped.get(row.id)?.identifier ?? row.fields?.identifier;
            if (!identifier) continue;
            const used = identifiers.get(row.uri) || new Map<string, string>();
            const owner = used.get(identifier);
            if (owner && (grouped.has(row.id) || grouped.has(owner))) {
                throw new Error(`Duplicate identifier: ${identifier}`);
            }
            used.set(identifier, row.id);
            identifiers.set(row.uri, used);
        }
        for (const [id, updates] of grouped) {
            const row = rowFor(id);
            const document = documentFor(row.uri);
            const before = document.text.slice(row.start, row.end);
            addEdit(document, changedSpan(before, editDeclaration(before, updates, eolFor(document)), row.start));
        }
    };
    switch (operation.kind) {
        case 'cells': editCells(operation.cells); break;
        case 'requirements': createRequirements(operation.uri, operation.parentId, operation.items); break;
        case 'deleteRelationship': deleteLink(operation.linkId); break;
        case 'deleteElement': {
            const row = rowFor(operation.id);
            const document = documentFor(row.uri);
            const contained = new Set(snapshot.rows.filter(candidate => candidate.uri === row.uri
                && candidate.start >= row.start && candidate.end <= row.end).map(candidate => candidate.id));
            const externalLinks = snapshot.links.filter(link =>
                ((link.sourceId && contained.has(link.sourceId))
                    || (link.targetId && contained.has(link.targetId)))
                && !(link.uri === row.uri && link.start !== undefined && link.end !== undefined
                    && link.start >= row.start && link.end <= row.end));
            if (externalLinks.length) {
                throw new Error('Remove relationships to this element or its contents before deleting it.');
            }
            if (row.end <= row.start) throw new Error('This element has no removable source declaration.');
            const preceding = maskComments(document.text.slice(0, row.start));
            const prefix = /(?:^|[;{}])\s*((?:(?:public|private|protected|abstract|in|out|inout|ref|readonly|derived)\s+)*)$/
                .exec(preceding);
            if (!prefix) throw new Error('This declaration has an advanced prefix. Delete it in source.');
            let start = row.start - prefix[1].length;
            let end = row.end;
            const lineStart = document.text.lastIndexOf('\n', start - 1) + 1;
            const newline = document.text.indexOf('\n', end);
            const lineEnd = newline < 0 ? document.text.length : newline;
            if (/^[\t ]*$/.test(document.text.slice(lineStart, start))
                && /^[\t \r]*$/.test(document.text.slice(end, lineEnd))) {
                start = lineStart;
                end = newline < 0 ? lineEnd : newline + 1;
            }
            addEdit(document, { start, end, expected: document.text.slice(start, end), text: '' });
            break;
        }
        case 'relationship':
            if (operation.linkId) deleteLink(operation.linkId);
            addLink(operation.type, operation.sourceId, operation.targetId);
            break;
        case 'paste': {
            if (operation.mode === 'requirements') {
                const records = parsePaste(operation.text,
                    ['name', 'identifier', 'documentation', 'typeName', 'definition']);
                createRequirements(operation.uri, operation.parentId, records.map(record => {
                    if (record.definition && !['true', 'false'].includes(record.definition)) {
                        throw new Error('definition must be true or false.');
                    }
                    return { name: record.name || '', identifier: record.identifier || '',
                        documentation: record.documentation || '', typeName: record.typeName || '',
                        definition: record.definition === 'true' };
                }));
            } else if (operation.mode === 'relationships') {
                for (const record of parsePaste(operation.text, ['kind', 'source', 'target'])) {
                    if (!['satisfy', 'verify', 'dependency'].includes(record.kind)) {
                        throw new Error('kind must be satisfy, verify, or dependency.');
                    }
                    const source = elementNamed(snapshot, record.source);
                    const target = elementNamed(snapshot, record.target);
                    if (!source || !target) throw new Error('Use unique, loaded qualified names for source and target.');
                    addLink(record.kind as LinkKind, source.id, target.id);
                }
            } else if (operation.mode === 'updates') {
                const records = parsePaste(operation.text, ['qualifiedName', ...fieldNames]);
                editCells(records.map(record => {
                    const row = elementNamed(snapshot, record.qualifiedName);
                    if (!row) throw new Error(`Unknown or ambiguous qualifiedName: ${record.qualifiedName}`);
                    const fields = Object.fromEntries(fieldNames.filter(field => record[field] !== undefined)
                        .map(field => [field, record[field]]));
                    return { id: row.id, fields };
                }));
            } else throw new Error('Unknown paste mode.');
            break;
        }
        default: throw new Error('Unknown edit operation.');
    }
    for (const { document, parent, members } of pendingMembers.values()) {
        const eol = eolFor(document);
        if (parent) {
            const before = document.text.slice(parent.start, parent.end);
            const after = parent.type.includes('verification')
                ? insertVerification(before, members, eol) : insertMembers(before, members, eol);
            addEdit(document, changedSpan(before, after, parent.start));
        } else {
            addEdit(document, { start: document.text.length, end: document.text.length,
                expected: '', text: `${eol}${members.join(eol)}${eol}` });
        }
    }
    for (const plan of plans.values()) {
        const document = documentFor(plan.uri);
        applySourceEdits(document.text, plan.version, document.version, plan.edits);
    }
    if (!plans.size) throw new Error('No changes to apply.');
    return [...plans.values()];
}

/** Show full affected source lines so minimal edits remain understandable in review. */
export function previewChanges(snapshot: ModelSnapshot, plans: PlannedDocument[]): {
    file: string; before: string; after: string;
}[] {
    return plans.flatMap(plan => {
        const document = snapshot.documents.find(candidate => candidate.uri === plan.uri);
        if (!document) throw new Error('Preview document is no longer loaded.');
        return plan.edits.map(edit => {
            const start = document.text.lastIndexOf('\n', Math.max(0, edit.start - 1)) + 1;
            const newline = document.text.indexOf('\n', edit.end);
            const end = newline < 0 ? document.text.length : newline;
            return { file: document.label, before: document.text.slice(start, end),
                after: document.text.slice(start, edit.start) + edit.text + document.text.slice(edit.end, end) };
        });
    });
}
