import type { Program } from "typescript";

export interface PublicApiDeclarations {
  exports: Record<string, Record<string, string>>;
  dependencySignatures: Record<string, Record<string, string>>;
  declarations: Record<string, string>;
}

export function snapshotPublicApi(program: Program, entries: ReadonlyArray<readonly [entry: string, path: string]>, ownedDirectory: string): PublicApiDeclarations;
