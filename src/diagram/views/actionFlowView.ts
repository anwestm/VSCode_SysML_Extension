/**
 * Action Flow View (8.2.3.17, Table 15). Each exposed action or action
 * definition is drawn with its graphical "action flow" compartment: its
 * subactions and control nodes, its parameters on its boundary, and the
 * successions, flows and bindings between them.
 *
 * - Subactions show their parameters as pins on their boundary (`in` left,
 *   `out` right, Table 15 "Action with Parameters").
 * - `first start;`, `then done;` and `then terminate;` get the start,
 *   done and terminate symbols; fork/join are bars, decision/merge diamonds.
 * - Successions are dashed with an open arrow, a guard as `[guard]`; flows
 *   solid with a filled arrow; bindings carry `=` (Table 15 "Action with
 *   Graphical Compartment", "Actions with Control Nodes").
 * - Subactions performed by parts (`perform action0.action1;` in a part) are
 *   grouped in swimlanes headed `«performer» part0.part1` (Table 15 "Perform
 *   Actions Swimlanes").
 *
 * Node ids are feature paths (`Pkg::action1.action2`), so the parameters of
 * two subactions typed by one definition stay apart.
 */

import type { ModelConnection, ModelElement, ModelIndex } from '../model/modelIndex';
import type { Production } from '../notation/catalogue';
import { actionBodyRows, actionExpressionSegments, codeSegments, featureRow, type LabelContext } from '../notation/labels';
import { line, type TextLine } from '../notation/text';
import { connectionLabels, elementNode, exposedElements, exposedRoots, semanticClasses, viewFrame, type NodeOptions } from './common';
import type { DiagramGraph, EdgeLabel, GraphCompartment, GraphEdge, GraphNode, GraphPort, PortSide } from '../core/graph';
import { passesFilters, type ViewSpec } from './viewSpec';

/** Control node kinds as the language server names them, with their production. */
const CONTROL_NODES: Readonly<Record<string, Production>> = {
    fork: 'fork-node', join: 'join-node', decide: 'decision-node', merge: 'merge-node',
};

/** If and loop actions: drawn with their conditions and bodies even without a name. */
const STRUCTURED = new Set(['if action', 'while loop action', 'for loop action']);

/** Feature kinds drawn as nodes in an action flow compartment. */
function isFlowNode(element: ModelElement): boolean {
    if (element.isDefinition || element.stateAction) return false;
    return element.kind in CONTROL_NODES || /\baction$/.test(element.kind);
}

export interface ActionFlowOptions extends NodeOptions {
    /**
     * How a loop's body is drawn (8.2.3.17 action-body): `graphical`, its
     * actions and successions as an action flow inside the loop (Table 15,
     * p. 94; the default), or `textual`, its statements as written (pp. 93, 95).
     */
    readonly actionBodies?: 'graphical' | 'textual';
}

export function buildActionFlowView(index: ModelIndex, view: ViewSpec, options: ActionFlowOptions): DiagramGraph {
    const { ids: exposedIds, roots } = exposedRoots(index, view, element => /\baction( def)?$/.test(element.kind));
    const context: LabelContext = { index, viewNamespaceId: view.namespaceId, shown: exposedIds };
    const edges: GraphEdge[] = [];
    const parts = new BoundParts(index, view, options, context, roots[0]);
    const registry = new FlowRegistry(index);
    const built = roots.map(root => new ActionFlow(index, view, options, context, edges, registry, parts).build(root));
    const { bound, added } = registry.bindAcross(edges);
    const nodes = withPorts(built, bound, added);
    return { frame: viewFrame(index, view), layout: 'actionFlow', nodes: parts.around(nodes), edges };
}

/**
 * A parameter whose value names a pin outside the action flow it is drawn in
 * (`in charge = monitor.charge;` in a loop body), or outside the textual body
 * of an if or loop action it is written in.
 */
interface CrossBinding {
    readonly pinId: string;
    readonly chain: readonly string[];
    /** The pin as drawn once bound: without its value, which the binding shows. */
    readonly bound: GraphPort;
    /** A pin drawn only when bound, on this node: a parameter in a textual body, on its if or loop action. */
    readonly addTo?: string;
}

/**
 * What the action flows of one diagram share: the nodes and pins drawn in
 * each, so a parameter in a nested flow (a loop body) can be bound to a
 * pin of an enclosing one. Those bindings are drawn once every flow is built,
 * so the pin they name may be drawn before or after them.
 */
class FlowRegistry {
    readonly pins = new Set<string>();
    /** Node ids by element id; an element drawn more than once (inherited by two subactions) has several. */
    private readonly nodes = new Map<string, string[]>();
    private readonly pending: CrossBinding[] = [];

    constructor(private readonly index: ModelIndex) {}

    node(elementId: string, nodeId: string): void {
        const ids = this.nodes.get(elementId) ?? [];
        if (!ids.includes(nodeId)) this.nodes.set(elementId, [...ids, nodeId]);
    }

    defer(binding: CrossBinding): void {
        this.pending.push(binding);
    }

    /**
     * Draws the deferred bindings whose value names a drawn pin: the pin of
     * the last element of the chain on the node of the one before it (or of
     * its owner), the drawing of it nearest the bound pin. Returns the bound
     * pins, relabelled, and the pins to add, by node.
     */
    bindAcross(edges: GraphEdge[]): { bound: Map<string, GraphPort>; added: Map<string, GraphPort[]> } {
        const bound = new Map<string, GraphPort>();
        const added = new Map<string, GraphPort[]>();
        for (const binding of this.pending) {
            const chain = this.index.chain(binding.chain);
            const parameter = chain?.[chain.length - 1];
            const holder = chain && chain.length > 1 ? chain[chain.length - 2] : parameter && this.index.owner(parameter);
            if (!parameter?.name || !holder) continue;
            const target = (this.nodes.get(holder.id) ?? [])
                .map(nodeId => `${nodeId}.${parameter.name}`)
                .filter(pin => this.pins.has(pin) && pin !== binding.pinId)
                .sort((a, b) => sharedPrefix(b, binding.pinId) - sharedPrefix(a, binding.pinId))[0];
            if (!target) continue;
            const id = `binding-connection:${target}->${binding.pinId}`;
            if (edges.some(edge => edge.id === id)) continue;
            edges.push({
                id, production: 'binding-connection', source: target, target: binding.pinId,
                labels: [{ placement: 'center', lines: [line('edge-label', '=')] }], layoutReversed: false, classes: [],
            });
            if (binding.addTo) added.set(binding.addTo, [...added.get(binding.addTo) ?? [], binding.bound]);
            else bound.set(binding.pinId, binding.bound);
        }
        return { bound, added };
    }
}

function sharedPrefix(a: string, b: string): number {
    let n = 0;
    while (n < a.length && n < b.length && a[n] === b[n]) n++;
    return n;
}

/** The nodes with the given pins in place of theirs, and the added ones, at any depth. */
function withPorts(nodes: readonly GraphNode[], ports: ReadonlyMap<string, GraphPort>, added: ReadonlyMap<string, readonly GraphPort[]>): GraphNode[] {
    if (!ports.size && !added.size) return [...nodes];
    return nodes.map(node => ({
        ...node,
        ports: [...node.ports.map(port => ports.get(port.id) ?? port), ...added.get(node.id) ?? []],
        children: withPorts(node.children, ports, added),
    }));
}

/**
 * Exposed parts whose ports a parameter of the flow is bound to (Table 15
 * "Accept and Send Action Flow": `in :>> receiver = viewPort;`). A part is
 * drawn only with the ports bound to, on the side facing the flow: a part
 * exposed before the first action stands before it, one exposed after it
 * stands after it.
 */
class BoundParts {
    private readonly nodes = new Map<string, GraphNode>();
    private readonly order: ModelElement[];
    private readonly before = new Set<string>();

    constructor(
        private readonly index: ModelIndex,
        view: ViewSpec,
        private readonly options: NodeOptions,
        private readonly context: LabelContext,
        firstAction: ModelElement | undefined,
    ) {
        const exposed = exposedElements(index, view);
        this.order = exposed.filter(element => /^part( def)?$/.test(element.kind));
        const actionAt = firstAction ? exposed.indexOf(firstAction) : -1;
        for (const part of this.order) if (exposed.indexOf(part) < actionAt) this.before.add(part.id);
    }

    /** The pin of a bound port of an exposed part, drawn on demand. */
    portFor(element: ModelElement): string | undefined {
        if (element.kind !== 'port') return undefined;
        const part = this.index.owner(element);
        if (!part || !this.order.some(candidate => candidate.id === part.id)) return undefined;
        const node = this.nodes.get(part.id) ?? {
            ...elementNode(this.index, part, this.context, this.options, new Set(), part.id),
            compartments: [], children: [], ports: [],
        };
        const id = `${part.id}.${element.name}`;
        if (!node.ports.some(port => port.id === id)) {
            const side: PortSide = this.before.has(part.id) ? 'right' : 'left';
            const port: GraphPort = {
                id, production: side === 'right' ? 'port-r' : 'port-l', elementId: element.id,
                label: [line('port-label', element.name)], side, dashed: false, labelInside: false, ports: [],
                classes: semanticClasses(element),
                ...(element.direction ? { direction: element.direction } : {}),
            };
            this.nodes.set(part.id, { ...node, ports: [...node.ports, port] });
        } else {
            this.nodes.set(part.id, node);
        }
        return id;
    }

    /** The diagram's nodes: the bound parts before and after the actions, in the order they are exposed. */
    around(actions: GraphNode[]): GraphNode[] {
        const drawn = (before: boolean): GraphNode[] => this.order
            .filter(part => this.before.has(part.id) === before)
            .map(part => this.nodes.get(part.id))
            .filter((node): node is GraphNode => node !== undefined);
        return [...drawn(true), ...actions, ...drawn(false)];
    }
}

class ActionFlow {
    private readonly ids = new Set<string>();
    private readonly ports = new Set<string>();
    private readonly drawn = new Set<string>();
    private readonly symbols: GraphNode[] = [];

    constructor(
        private readonly index: ModelIndex,
        private readonly view: ViewSpec,
        private readonly options: ActionFlowOptions,
        private readonly context: LabelContext,
        private readonly edges: GraphEdge[],
        private readonly registry: FlowRegistry,
        private readonly parts?: BoundParts,
    ) {}

    build(root: ModelElement, id = root.id): GraphNode {
        this.registry.node(root.id, id);
        const features = this.index.features(root.id)
            .filter(entry => passesFilters(entry.element, this.view.filters))
            .map(entry => entry.element);
        const children = features.filter(element => isFlowNode(element)
            && (element.name || element.kind in CONTROL_NODES || element.actionExpression !== undefined || STRUCTURED.has(element.kind)));
        const nodeContext: LabelContext = { ...this.context, shown: new Set([...this.context.shown ?? [], root.id]) };
        const childNodes = new Map<string, GraphNode>();
        for (const child of children) {
            const childId = `${id}.${child.name || `#${child.symbolId ?? childNodes.size}`}`;
            // A subaction is named within the action, also one inherited from its definition (`brake : Brake`).
            const childContext: LabelContext = child.ownerId ? { ...nodeContext, shown: new Set([...nodeContext.shown ?? [], child.ownerId]) } : nodeContext;
            childNodes.set(child.id, this.childNode(child, childId, childContext));
        }
        const base = elementNode(this.index, root, this.context, this.options, new Set(), id);
        const ownPorts = this.parameters(root, id, true);

        const resolve = (path: string, chain?: readonly string[]): string | undefined => this.end(id, path, chain, childNodes);
        const first = this.edges.length;
        for (const contextId of this.contextsOf(root)) {
            for (const connection of this.index.connections.filter(c => c.contextId === contextId)) {
                this.connect(connection, resolve);
                const target = connection.kind === 'flow' ? resolve(connection.target, connection.targetChain) : undefined;
                if (target?.endsWith('.payload')) this.showPayloadSource(target, connection.source, childNodes);
            }
        }
        // Parameters bound by their values (`in item scene = trigger.scene;`): a binding, `=`, to what they name.
        this.bindValues(root, id, root, resolve);
        for (const [elementId, node] of [...childNodes]) {
            const bound = this.bindValues(this.index.require(elementId), node.id, root, resolve);
            if (bound.size) {
                const current = childNodes.get(elementId) ?? node;
                childNodes.set(elementId, { ...current, ports: current.ports.map(port => bound.get(port.id) ?? port) });
            }
        }
        const own = this.edges.slice(first);

        // Swimlanes: subactions performed by parts, by performer.
        const performed = this.swimlanes(root, childNodes);
        // The action's own attributes above its action flow, which is then titled (Table 15 "Action with Until Loop").
        const attributes = base.compartments.filter(c => c.production === 'attributes-compartment');
        const compartments: GraphCompartment[] = attributes.length && (childNodes.size || this.symbols.length)
            ? [...attributes, { id: `${id}#action-flow`, production: 'action-flow-compartment', title: 'action flow', rows: [] }]
            : attributes;
        if (!performed.size) {
            return {
                ...base,
                compartments,
                children: [...this.symbols, ...childNodes.values()],
                ports: ownPorts,
            };
        }
        // Every node in a lane: a symbol or unperformed subaction joins the lane
        // of the first node it is connected to (else the first lane).
        const laneOf = new Map<string, string>();
        for (const [performerId, members] of performed) for (const member of members) laneOf.set(member.id, performerId);
        const pending = [...this.symbols, ...[...childNodes.values()].filter(node => !laneOf.has(node.id))];
        for (let pass = 0; pass < pending.length && pending.some(node => !laneOf.has(node.id)); pass++) {
            for (const node of pending) {
                if (laneOf.has(node.id)) continue;
                const neighbour = own.map(edge => edge.source === node.id ? edge.target : edge.target === node.id ? edge.source : undefined)
                    .map(other => other && laneOf.get(this.nodeOf(other)))
                    .find(lane => lane !== undefined);
                if (neighbour) laneOf.set(node.id, neighbour);
            }
        }
        const firstLane = [...performed.keys()][0];
        for (const node of pending) {
            if (!laneOf.has(node.id)) laneOf.set(node.id, firstLane);
            const lane = laneOf.get(node.id) as string;
            performed.set(lane, [...performed.get(lane) ?? [], node]);
        }
        const lanes = [...performed].map(([performerId, children]): GraphNode => {
            const performer = this.index.require(performerId);
            return {
                id: `${id}.#lane:${performerId}`,
                production: 'swimlane',
                elementId: performerId,
                header: [line('keyword', '«performer»'), line('name', this.performerPath(performer))],
                compartments: [],
                children,
                ports: [],
                classes: ['sysml-swimlane'],
            };
        });
        return { ...base, compartments, children: lanes, ports: ownPorts, lanes: true };
    }

    private childNode(element: ModelElement, id: string, context: LabelContext): GraphNode {
        this.ids.add(id);
        this.registry.node(element.id, id);
        const control = CONTROL_NODES[element.kind];
        if (control) {
            return {
                id, production: control, elementId: element.id,
                // Control nodes are named beside their symbol, without a keyword (Table 15).
                header: element.name ? [line('name', element.name)] : [],
                compartments: [], children: [], ports: [], classes: semanticClasses(element),
            };
        }
        const base = elementNode(this.index, element, context, this.options, new Set(), id);
        // An unnamed if or loop action has its keyword only.
        const header = STRUCTURED.has(element.kind) && !element.name ? base.header.slice(0, 1) : base.header;
        if (this.graphicalBody(element)) {
            // The loop body as an action flow of its own (Table 15 "Action with Until Loop (body in graphical notation)").
            const body = new ActionFlow(this.index, this.view, this.options, context, this.edges, this.registry, this.parts).build(element, id);
            const parts = element.structured ?? {};
            const condition = (production: Production, title: string, value: string | undefined): GraphCompartment[] =>
                value === undefined ? [] : [{ id: `${id}#${production}`, production, title, rows: [line('row', ...codeSegments(value))] }];
            return {
                ...body, header,
                compartments: [
                    ...condition('while-condition', 'while condition', parts.whileCondition),
                    ...condition('iteration', 'for iterator', parts.forIterator),
                    { id: `${id}#loop-body`, production: 'loop-body', title: 'loop body', rows: [] },
                ],
                footer: condition('until-condition', 'until condition', parts.untilCondition),
                ports: this.parameters(element, id, false),
            };
        }
        if (STRUCTURED.has(element.kind)) this.bodyBindings(element, element, id, []);
        return { ...base, header, compartments: structuredCompartments(element, id), ports: this.parameters(element, id, false) };
    }

    /**
     * Parameters in the textual body of an if or loop action (`action addCharge
     * { in charge = monitor.charge; }`) whose value names a pin outside it: a
     * pin on the if or loop node, `addCharge.charge`, bound to that pin once
     * every flow is drawn. A parameter bound to nothing drawn gets no pin.
     */
    private bodyBindings(structured: ModelElement, owner: ModelElement, nodeId: string, path: readonly string[]): void {
        const inside = (id: string): boolean => {
            for (let at = this.index.get(id); at; at = this.index.owner(at)) if (at.id === structured.id) return true;
            return false;
        };
        for (const { element } of this.index.features(owner.id)) {
            if (!isFlowNode(element) || !element.name) continue;
            const named = [...path, element.name];
            for (const { element: parameter } of this.index.features(element.id)) {
                if (!parameter.direction || !parameter.name || !parameter.valueChain?.length) continue;
                if (inside(parameter.valueChain[0])) continue;
                const side: PortSide = parameter.direction === 'out' ? 'right' : 'left';
                const pinId = `${nodeId}.${[...named, parameter.name].join('.')}`;
                this.registry.defer({
                    pinId, chain: parameter.valueChain, addTo: nodeId,
                    bound: {
                        id: pinId, production: `param-${side[0]}` as Production, elementId: parameter.id,
                        label: [line('port-label', [...named, parameter.name].join('.'))],
                        direction: parameter.direction, side, dashed: false, labelInside: false, ports: [],
                        classes: semanticClasses(parameter),
                    },
                });
            }
            this.bodyBindings(structured, element, nodeId, named);
        }
    }

    /** A loop drawn with its body as an action flow: by default, when the body has actions to draw. */
    private graphicalBody(element: ModelElement): boolean {
        if (this.options.actionBodies === 'textual' || !/^(while|for) loop action$/.test(element.kind)) return false;
        return this.index.features(element.id).some(entry => isFlowNode(entry.element));
    }

    /** Parameters (directed features) as pins: `in` left, `out` right, `inout` left (Table 15). */
    private parameters(element: ModelElement, nodeId: string, labelInside: boolean): GraphPort[] {
        return this.index.features(element.id)
            .filter(entry => entry.element.direction && entry.element.name && passesFilters(entry.element, this.view.filters))
            .map(entry => {
                const parameter = entry.element;
                const side: PortSide = parameter.direction === 'out' ? 'right' : 'left';
                const id = `${nodeId}.${parameter.name}`;
                this.ports.add(id);
                this.registry.pins.add(id);
                return {
                    id,
                    production: `param-${side[0]}` as Production,
                    elementId: parameter.id,
                    label: [parameterLabel(parameter, entry.inherited, element)],
                    direction: parameter.direction,
                    side,
                    dashed: false,
                    labelInside,
                    ports: [],
                    classes: semanticClasses(parameter),
                };
            });
    }

    /**
     * The node or pin a succession, flow or binding end names, relative to the
     * action: `start`, `done`, `terminate#1` and `decide#1` (unnamed nodes, as
     * the language server numbers them), a subaction, or a parameter path:
     * the shown node or pin its path names, else the node of the element the
     * language server resolves its first part to (`chain`).
     */
    private end(
        id: string, path: string, chain: readonly string[] | undefined,
        childNodes: Map<string, GraphNode>,
    ): string | undefined {
        if (path === 'start') return this.symbol(`${id}.#start`, 'start-node');
        if (path === 'done') return this.symbol(`${id}.#done`, 'done-node');
        const numbered = /^([a-z]+)#(\d+)$/.exec(path);
        if (numbered) {
            // An unnamed node: the element the language server resolves it to.
            const [, keyword, n] = numbered;
            const node = chain?.[0] === undefined ? undefined : childNodes.get(chain[0]);
            if (node) return node.id;
            return keyword === 'terminate' ? this.symbol(`${id}.#terminate${n}`, 'terminate-node') : undefined;
        }
        // A feature path; a quoted name may itself contain dots ('state1.1'). The longest shown prefix wins.
        const segments = path.replace(/::/g, '.').split('.');
        const pin = segments.length === 2 && this.payloadPin(`${id}.${segments[0]}`, segments[1], childNodes);
        if (pin) return pin;
        for (let n = segments.length; n > 0; n--) {
            const candidate = `${id}.${segments.slice(0, n).join('.')}`;
            if (this.ports.has(candidate) || this.ids.has(candidate)) return candidate;
        }
        return chain?.[0] === undefined ? undefined : childNodes.get(chain[0])?.id;
    }

    /**
     * Bindings from the parameters of `element` (drawn as pins of `nodeId`)
     * whose values name another pin or a bound port; returns those pins
     * relabelled without the value, which the binding now shows.
     */
    private bindValues(
        element: ModelElement, nodeId: string, root: ModelElement, resolve: (path: string, chain?: readonly string[]) => string | undefined,
    ): Map<string, GraphPort> {
        const relabelled = new Map<string, GraphPort>();
        for (const { element: parameter, inherited } of this.index.features(element.id)) {
            if (!parameter.direction || !parameter.name || parameter.value === undefined) continue;
            const pinId = `${nodeId}.${parameter.name}`;
            if (!this.ports.has(pinId)) continue;
            const path = withinAction(parameter.value.trim(), root);
            if (!/^[A-Za-z_'][\w.' ]*$/.test(path)) continue;
            let target = this.ports.has(`${root.id}.${path}`) || path.includes('.') ? resolve(path, parameter.valueChain) : undefined;
            if (target && !this.ports.has(target)) target = undefined;
            if (!target) {
                const named = this.index.chain(parameter.valueChain);
                const last = named?.[named.length - 1];
                target = last && last.id !== parameter.id ? this.parts?.portFor(last) : undefined;
            }
            const bound: GraphPort = {
                id: pinId, production: `param-${parameter.direction === 'out' ? 'r' : 'l'}` as Production, elementId: parameter.id,
                label: [parameterLabel({ ...parameter, value: undefined }, inherited, element)],
                direction: parameter.direction, side: parameter.direction === 'out' ? 'right' : 'left',
                dashed: false, labelInside: element.id === root.id, ports: [], classes: semanticClasses(parameter),
            };
            // A pin of an enclosing flow (`monitor.charge` from a loop body, `monitor` before the loop): bound once all are drawn.
            if (!target && parameter.valueChain?.length) this.registry.defer({ pinId, chain: parameter.valueChain, bound });
            if (!target || target === pinId) continue;
            const id = `binding-connection:${target}->${pinId}`;
            if (this.drawn.has(id)) continue;
            this.drawn.add(id);
            this.edges.push({
                id, production: 'binding-connection', source: target, target: pinId,
                labels: [{ placement: 'center', lines: [line('edge-label', '=')] }], layoutReversed: false, classes: [],
            });
            relabelled.set(pinId, bound);
        }
        return relabelled;
    }

    /**
     * The payload of a send or accept action as a pin, when a flow names it
     * (Table 15 "Accept Action (with succession flow to next action)", "Send
     * Action (with succession flow from other action)"): an accept action's
     * payload (`scene : Scene`) leaves on its right, a send action's
     * `payload` enters on its left.
     */
    private payloadPin(nodeId: string, name: string, childNodes: Map<string, GraphNode>): string | undefined {
        const pinId = `${nodeId}.${name}`;
        if (this.ports.has(pinId)) return pinId;
        const node = [...childNodes.values()].find(candidate => candidate.id === nodeId);
        const element = node?.elementId ? this.index.get(node.elementId) : undefined;
        if (!node || !element || element.actionExpression === undefined) return undefined;
        let label: string;
        let side: PortSide;
        if (element.kind === 'accept action') {
            // `scene : Scene via viewPort`: the payload declaration before `via`, `at`, `after` or `when`.
            const payload = element.actionExpression.split(/\s+\b(?:via|at|after|when)\b/)[0].trim();
            if (!new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(payload)) return undefined;
            label = payload;
            side = 'right';
        } else if (element.kind === 'send action' && name === 'payload') {
            label = 'payload';
            side = 'left';
        } else {
            return undefined;
        }
        this.ports.add(pinId);
        const port: GraphPort = {
            id: pinId, production: `param-${side[0]}` as Production, label: [line('port-label', label)],
            direction: side === 'right' ? 'out' : 'in', side, dashed: false, labelInside: false, ports: [], classes: [],
        };
        childNodes.set(element.id, { ...node, ports: [...node.ports, port] });
        return pinId;
    }

    /**
     * A send action that names no payload of its own shows what flows into
     * its `payload` before the rest (Table 15, p. 98: `shoot.picture via displayPort`).
     */
    private showPayloadSource(pinId: string, source: string, childNodes: Map<string, GraphNode>): void {
        for (const [elementId, node] of childNodes) {
            if (pinId !== `${node.id}.payload`) continue;
            const element = this.index.get(elementId);
            const expression = element?.actionExpression;
            if (element?.kind !== 'send action' || expression === undefined || !/^(via|to)\b|^$/.test(expression.trim())) return;
            const detail = line('detail', ...actionExpressionSegments(`${source} ${expression}`.trim()));
            const header = node.header.length && node.header[node.header.length - 1].role === 'detail'
                ? [...node.header.slice(0, -1), detail] : [...node.header, detail];
            childNodes.set(elementId, { ...node, header });
        }
    }

    private symbol(id: string, production: Production): string {
        if (!this.ids.has(id)) {
            this.ids.add(id);
            this.symbols.push({ id, production, header: [], compartments: [], children: [], ports: [], classes: [] });
        }
        return id;
    }

    private connect(connection: ModelConnection, resolve: (path: string, chain?: readonly string[]) => string | undefined): void {
        const production = PRODUCTIONS[connection.kind];
        if (!production) return;
        const element = this.index.get(connection.elementId);
        if (element && !passesFilters(element, this.view.filters)) return;
        const source = resolve(connection.source, connection.sourceChain);
        const target = resolve(connection.target, connection.targetChain);
        if (!source || !target || source === target) return;
        const flowProduction: Production = production === 'flow' && element?.kind === 'succession flow' ? 'succession-flow' : production;
        const labels: EdgeLabel[] = production === 'aflow-succession'
            ? guardLabels(connection)
            : connectionLabels(element, connection, flowProduction);
        const id = `${flowProduction}:${source}->${target}`;
        if (this.drawn.has(id)) return;
        this.drawn.add(id);
        this.edges.push({
            id, production: flowProduction, elementId: connection.elementId, source, target, labels,
            layoutReversed: false,
            classes: element ? semanticClasses(element).filter(c => c.startsWith('sysml-meta-')) : [],
        });
    }

    /** The node an edge end belongs to: the end itself, or the node of a pin. */
    private nodeOf(end: string): string {
        return this.ports.has(end) ? end.slice(0, end.lastIndexOf('.')) : end;
    }

    /** Subactions performed by parts, by performer (Table 15 "Perform Actions Swimlanes"). */
    private swimlanes(root: ModelElement, childNodes: ReadonlyMap<string, GraphNode>): Map<string, GraphNode[]> {
        const byPerformer = new Map<string, GraphNode[]>();
        for (const perform of this.index.all()) {
            if (perform.kind !== 'perform action') continue;
            const performer = this.index.owner(perform);
            if (!performer || !/^part\b/.test(performer.kind) || performer.isDefinition) continue;
            const performed = perform.references.map(ref => ref.id).find(ref => ref && childNodes.has(ref));
            if (!performed) continue;
            const list = byPerformer.get(performer.id) ?? [];
            const node = childNodes.get(performed);
            if (node && !list.includes(node)) list.push(node);
            byPerformer.set(performer.id, list);
        }
        return byPerformer;
    }

    /** `part0.part1`: the performer's path from the outermost part usage it is nested in. */
    private performerPath(performer: ModelElement): string {
        const names = [performer.name];
        for (let owner = this.index.owner(performer); owner && /^part\b/.test(owner.kind) && !owner.isDefinition; owner = this.index.owner(owner)) {
            names.unshift(owner.name);
        }
        return names.join('.');
    }

    /** The action and its generals: successions they declare are drawn too. */
    private contextsOf(element: ModelElement): Set<string> {
        const result = new Set<string>();
        const visit = (current: ModelElement): void => {
            if (result.has(current.id)) return;
            result.add(current.id);
            for (const ref of [...current.types, ...current.specializes, ...current.subsets, ...current.redefines]) {
                const general = this.index.get(ref.id);
                if (general) visit(general);
            }
        };
        visit(element);
        return result;
    }
}

const PRODUCTIONS: Readonly<Partial<Record<ModelConnection['kind'], Production>>> = {
    succession: 'aflow-succession', flow: 'flow', binding: 'binding-connection',
};

/** `[guard]` on a conditional succession, `[else]` on the default branch (Table 15). */
function guardLabels(connection: ModelConnection): EdgeLabel[] {
    const guard = connection.isElse ? 'else' : connection.guard;
    return guard ? [{ placement: 'center', lines: [line('edge-label', `[${guard}]`)] }] : [];
}

/**
 * `param1 : ItemDef1`: the parameter's row without the direction keyword,
 * which its pin shows. A send or accept action's parameters redefine its
 * standard ones (`in picture :>> payload`); their pins show their own names
 * only (Table 15 "Accept and Send Action Flow").
 */
function parameterLabel(element: ModelElement, inherited: boolean, owner?: ModelElement): TextLine {
    const own = owner && /^(send|accept) action$/.test(owner.kind) ? { ...element, redefines: [], types: [] } : element;
    const row = featureRow({ element: own, inherited });
    const segments = [...row.segments];
    const first = segments.findIndex(segment => segment.kind === 'kw' && /^(in|out|inout)$/.test(segment.text.trim()));
    if (first >= 0) segments.splice(first, segments[first + 1]?.text === ' ' ? 2 : 1);
    return { role: 'port-label', segments };
}

/**
 * An if or loop action's textual compartments, in the order of the Table 15
 * figures: `if condition`, `then body`, `else body`; `while condition`,
 * `loop body`, `until condition`; `for iterator`, `loop body`.
 */
function structuredCompartments(element: ModelElement, nodeId: string): GraphCompartment[] {
    const parts = element.structured;
    if (!parts || !STRUCTURED.has(element.kind)) return [];
    const text = (production: Production, title: string, value: string | undefined): GraphCompartment[] =>
        value === undefined ? [] : [{ id: `${nodeId}#${production}`, production, title, rows: [line('row', ...codeSegments(value))] }];
    const body = (production: Production, title: string, statements: readonly string[] | undefined): GraphCompartment[] =>
        statements === undefined ? [] : [{ id: `${nodeId}#${production}`, production, title, rows: actionBodyRows(statements) }];
    if (element.kind === 'if action') {
        return [
            ...text('if-condition', 'if condition', parts.ifCondition),
            ...body('then-body', 'then body', parts.body ?? []),
            ...body('else-body', 'else body', parts.elseBody),
        ];
    }
    if (element.kind === 'for loop action') {
        return [...text('iteration', 'for iterator', parts.forIterator), ...body('loop-body', 'loop body', parts.body ?? [])];
    }
    return [
        ...text('while-condition', 'while condition', parts.whileCondition),
        ...body('loop-body', 'loop body', parts.body ?? []),
        ...text('until-condition', 'until condition', parts.untilCondition),
    ];
}

/**
 * A value naming a feature of the action by a qualified name
 * (`takePicture::scene`, `'Some Package'::takePicture::scene`) as a path
 * within it (`scene`); other values as they are, with `::` read as `.`.
 */
function withinAction(value: string, root: ModelElement): string {
    if (!value.includes('::')) return value;
    const segments = value.split('::').map(segment => segment.trim());
    const at = root.name ? segments.lastIndexOf(root.name) : -1;
    return (at >= 0 ? segments.slice(at + 1) : segments).join('.');
}
