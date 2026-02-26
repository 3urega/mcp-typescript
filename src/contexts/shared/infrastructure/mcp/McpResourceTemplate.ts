import type { CodelyError } from "../../domain/CodelyError";
import { UriScheme } from "./McpResource";
import { McpResourceListResponse } from "./McpResourceListResponse";
import { McpResourceResponse } from "./McpResourceResponse";

export type McpResourceTemplateCompleteResponse = Record<
	string,
	(value: string) => Promise<string[]>
>;

export interface McpResourceTemplateErrorResponse {
	error: { message: string; code: number; uri?: string };
}

export interface McpResourceTemplate {
	name: string;
	title: string;
	description: string;
	uriTemplate: `${UriScheme}://${string}{${string}}${string}`;

	handler(
		uri: string,
		params: Record<string, string>,
	): Promise<McpResourceResponse>;

	list?(): Promise<McpResourceListResponse>;

	complete?(): McpResourceTemplateCompleteResponse;

	/** Opcional: convierte un CodelyError en una respuesta de error MCP (message, code, uri). */
	onError?(error: CodelyError, uri: string): McpResourceTemplateErrorResponse;
}
