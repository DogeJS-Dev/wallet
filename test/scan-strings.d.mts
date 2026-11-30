export interface Found { node: unknown; text: string; pos: 'text' | 'other' | 'hole'; line: number }
export function scanSource(fileName: string, source: string): { sf: unknown; found: Found[] };
export function scanFile(path: string): { file: string; line: number; pos: string; text: string }[];
export function staticText(node: unknown): string | null;
export function positionOf(node: unknown): 'text' | 'code' | 'other';
