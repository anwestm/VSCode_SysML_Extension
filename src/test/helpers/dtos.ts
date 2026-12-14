/**
 * `sysml/model` DTOs for tests, with the fields the server always sends filled
 * in, so a fixture writes only what the test is about.
 */

import type { RelationshipDTO, SysMLElementDTO } from 'sysml-v2-lsp';

type RelationshipFixture = Omit<RelationshipDTO, 'language'> & Partial<Pick<RelationshipDTO, 'language'>>;

/** A relationship as the server sends it; `language` defaults to `sysml`. */
export function rel(relationship: RelationshipFixture): RelationshipDTO {
    return { language: 'sysml', ...relationship };
}

/** The naming fields the server sends with every element: `name` as declared, no short name, shown as itself. */
export function declared(name: string): Pick<SysMLElementDTO, 'language' | 'declaredName' | 'declaredShortName' | 'displayName'> {
    return { language: 'sysml', declaredName: name || null, declaredShortName: null, displayName: name };
}
