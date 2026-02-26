/**
 * =============================================================================
 * PUNTO DE ENTRADA DEL SERVIDOR MCP (Model Context Protocol)
 * =============================================================================
 *
 * Este archivo es el "corazón" del servidor MCP. Aquí se:
 * 1. Crea la instancia del servidor MCP con sus capacidades
 * 2. Descubre y registra automáticamente Tools, Resources, ResourceTemplates y Prompts
 *    usando el contenedor de inyección de dependencias (cada feature se registra con un tag)
 * 3. Conecta el servidor al transporte (stdio = entrada/salida estándar)
 *
 * El cliente (p. ej. Cursor) se comunica con este servidor para obtener herramientas,
 * recursos y prompts que puede usar el modelo de IA.
 */

/* eslint-disable @typescript-eslint/explicit-function-return-type,@typescript-eslint/no-explicit-any */

// Necesario para que los decoradores de TypeScript (p. ej. @injectable) y la
// reflexión que usa diod funcionen correctamente en tiempo de ejecución.
import "reflect-metadata";

// SDK oficial de MCP: el servidor principal y el tipo para plantillas de URI
import {
	McpServer,
	ResourceTemplate,
} from "@modelcontextprotocol/sdk/server/mcp.js";
// Transporte stdio: la comunicación se hace por stdin/stdout (ideal para procesos locales)
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

// Error de dominio de la app; lo usamos para distinguir errores "nuestros" y manejarlos
import { CodelyError } from "../../contexts/shared/domain/CodelyError";
// Contenedor DI (diod): de aquí sacamos todas las implementaciones etiquetadas
import { container } from "../../contexts/shared/infrastructure/dependency-injection/diod.config";
// Tipos/contratos de los adaptadores MCP que registramos en el servidor
import { McpPrompt } from "../../contexts/shared/infrastructure/mcp/McpPrompt";
import { McpResource } from "../../contexts/shared/infrastructure/mcp/McpResource";
import { McpResourceTemplate } from "../../contexts/shared/infrastructure/mcp/McpResourceTemplate";
import { McpTool } from "../../contexts/shared/infrastructure/mcp/McpTool";

// -----------------------------------------------------------------------------
// CREACIÓN DEL SERVIDOR MCP
// -----------------------------------------------------------------------------
// Definimos nombre, versión y qué capacidades expone. El cliente usa esto para
// saber qué puede pedir (resources, tools, prompts).
const server = new McpServer({
	name: "eurega-mcp",
	version: "1.0.0",
	capabilities: {
		resources: true,
		tools: true,
		prompts: true,
	},
});

// -----------------------------------------------------------------------------
// REGISTRO DE TOOLS (HERRAMIENTAS)
// -----------------------------------------------------------------------------
// Buscamos en el contenedor todos los servicios etiquetados con "mcp-tool",
// los instanciamos y los registramos en el servidor.
//
// Ejemplo concreto:
// - La tool se define en otro archivo, p. ej. src/app/mcp/disk/tools/ViewDiskSpaceTool.ts:
//   una clase que implementa McpTool (name, title, description, inputSchema, handler).
// - Se registra en el contenedor en src/contexts/shared/infrastructure/dependency-injection/diod.config.ts:
//   builder.registerAndUse(ViewDiskSpaceTool).addTag("mcp-tool");
// - Este archivo (server.ts) no importa ViewDiskSpaceTool ni ninguna tool por nombre:
//   solo pide "todas las que tengan el tag mcp-tool" y las registra. Para añadir
//   una tool nueva: creas la clase, la registras en diod.config con .addTag("mcp-tool")
//   y ya aparece aquí automáticamente.
const tools = container
	.findTaggedServiceIdentifiers<McpTool>("mcp-tool")
	.map((identifier) => container.get(identifier));

tools.forEach((tool) => {
	// Cada tool se registra con: nombre, metadatos (título, descripción, schema de entrada)
	// y un handler que se ejecuta cuando el cliente invoca la herramienta.
	// Cast a any: nuestro McpToolResponse.content (ToolContent[]) es compatible en runtime
	// con CallToolResult (solo usamos text/image), pero los tipos del SDK son más estrictos.
	server.registerTool(
		tool.name,
		{
			title: tool.title,
			description: tool.description,
			inputSchema: tool.inputSchema as any,
		},
		async (args?: Record<string, unknown>) => {
			try {
				const response = await tool.handler(args);

				return {
					content: response.content,
					structuredContent: response.structuredContent,
					isError: response.isError,
				} as any;
			} catch (error) {
				// Si la tool tiene onError y el error es un CodelyError, lo convertimos
				// en una respuesta controlada en lugar de fallar con "Internal server error".
				if (tool.onError && error instanceof CodelyError) {
					const errorResponse = tool.onError(error);

					return {
						content: errorResponse.content,
						structuredContent: errorResponse.structuredContent,
						isError: errorResponse.isError,
					} as any;
				}

				throw new Error("Internal server error");
			}
		},
	);
});

// -----------------------------------------------------------------------------
// REGISTRO DE RESOURCES (RECURSOS ESTÁTICOS)
// -----------------------------------------------------------------------------
// Recursos con URI fija (sin parámetros). El cliente puede leer su contenido.
// Igual que con tools: descubrimos por tag "mcp-resource" y registramos cada uno.
const resources = container
	.findTaggedServiceIdentifiers<McpResource>("mcp-resource")
	.map((identifier) => container.get(identifier));

resources.forEach((resource) => {
	server.registerResource(
		resource.name,
		resource.uriTemplate,
		{
			title: resource.title,
			description: resource.description,
		},
		// Handler que devuelve el contenido del recurso cuando el cliente lo pide.
		async (_uri) => {
			const response = await resource.handler();

			return { contents: response.contents };
		},
	);
});

// -----------------------------------------------------------------------------
// REGISTRO DE RESOURCE TEMPLATES (RECURSOS CON URI PARAMETRIZADA)
// -----------------------------------------------------------------------------
// Son recursos cuya URI tiene variables (ej: "courses/{courseId}"). Permiten:
// - list: enumerar las URIs disponibles (p. ej. listar todos los cursos)
// - complete: autocompletado de parámetros si el SDK lo soporta
// - handler: devolver el contenido para una URI concreta (con parámetros ya resueltos)
const resourceTemplates = container
	.findTaggedServiceIdentifiers<McpResourceTemplate>("mcp-resource_template")
	.map((identifier) => container.get(identifier));

resourceTemplates.forEach((resourceTemplate) => {
	server.registerResource(
		resourceTemplate.name,
		new ResourceTemplate(resourceTemplate.uriTemplate, {
			// Función opcional que lista los recursos disponibles (nombre, uri, título, descripción).
			list: resourceTemplate.list
				? async () => {
						if (!resourceTemplate.list) {
							return { resources: [] };
						}

						const result = await resourceTemplate.list();

						return {
							resources: result.resources.map((response) => ({
								name: response.name,
								uri: response.uri,
								title: response.title,
								description: response.description,
							})),
						};
					}
				: undefined,
			complete: resourceTemplate.complete?.(),
		}),
		{
			title: resourceTemplate.title,
			description: resourceTemplate.description,
		},
		// Handler: recibe la URI final (href) y los parámetros extraídos de la plantilla.
		async (uri, params) => {
			try {
				const response = await resourceTemplate.handler(
					uri.href,
					params as Record<string, string>,
				);

				return { contents: response.contents };
			} catch (error) {
				// Errores de dominio: los convertimos a error MCP con código y datos (uri)
				// para que el cliente pueda interpretarlos correctamente.
				if (resourceTemplate.onError && error instanceof CodelyError) {
					const errorResponse = resourceTemplate.onError(
						error,
						uri.href,
					);

					throw generateMcpError(
						errorResponse.error.message,
						errorResponse.error.code,
						errorResponse.error.uri ?? uri.href,
					);
				}

				throw new Error("Internal server error");
			}
		},
	);
});

// -----------------------------------------------------------------------------
// REGISTRO DE PROMPTS
// -----------------------------------------------------------------------------
// Los prompts son plantillas de mensajes que el cliente puede solicitar (p. ej.
// "sugerir cursos"). El servidor devuelve mensajes y descripción para que el
// modelo los use como contexto o punto de partida.
const prompts = container
	.findTaggedServiceIdentifiers<McpPrompt>("mcp-prompt")
	.map((identifier) => container.get(identifier));

prompts.forEach((prompt) => {
	server.registerPrompt(
		prompt.name,
		{
			title: prompt.title,
			description: prompt.description,
			argsSchema: prompt.inputSchema as any,
		},
		async (params?: Record<string, unknown>) => {
			const response = await prompt.handler(params);

			return {
				messages: response.messages,
				description: response.description,
			};
		},
	);
});

// -----------------------------------------------------------------------------
// HELPER: ERROR EN FORMATO MCP
// -----------------------------------------------------------------------------
// El protocolo MCP puede esperar errores con .code y .data. Esta función crea
// un Error con esas propiedades para que el SDK los transmita bien al cliente.
function generateMcpError(message: string, code: number, uri: string): Error {
	const error = new Error(message);
	(error as any).code = code;
	(error as any).data = { uri };

	return error;
}

// -----------------------------------------------------------------------------
// ARRANQUE: CONECTAR SERVIDOR AL TRANSPORTE
// -----------------------------------------------------------------------------
// StdioServerTransport hace que el servidor lea de stdin y escriba en stdout.
// Así, Cursor (u otro cliente) puede ejecutar este proceso y comunicarse con él
// mediante pipes, sin necesidad de HTTP ni puertos.
async function main() {
	const transport = new StdioServerTransport();

	await server.connect(transport);
}

main().catch((error) => {
	console.error("Server error:", error);

	process.exit(1);
});
