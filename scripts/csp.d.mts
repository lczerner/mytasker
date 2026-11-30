// SPDX-License-Identifier: MIT
// Copyright 2026, Lukáš Czerner <lukas@czerner.cz>
export const HASHES: string;
export const CSP_DIRECTIVES: string[];
export const CSP_PLACEHOLDER: string;
export function inlineBlocks(html: string): { tag: 'script' | 'style'; attrs: string; content: string }[];
export function sha256Source(text: string): string;
export function cspFor(html: string): string;
export function parseCsp(policy: string): { directives: Map<string, string[]>; errors: string[] };
export function cspErrors(html: string): string[];
export function urlErrors(html: string): string[];
