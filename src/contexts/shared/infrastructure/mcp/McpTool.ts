import type { CodelyError } from "../../domain/CodelyError";
import { McpToolResponse } from "./McpToolResponse";

export interface McpTool {
	name: string;
	title: string;
	description: string;
	inputSchema: unknown;

	handler(args?: Record<string, unknown>): Promise<McpToolResponse>;

	/** Opcional: convierte un CodelyError en una McpToolResponse en lugar de fallar con "Internal server error". */
	onError?(error: CodelyError): McpToolResponse;
}
