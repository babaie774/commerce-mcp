import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  GetProductInput,
  getProductShape,
  productDetailShape,
  SearchProductsInput,
  searchProductsOutputShape,
  searchProductsShape,
} from '../../catalog/catalog.schemas.js';
import { CatalogService } from '../../catalog/catalog.service.js';
import { InvalidCursorError } from '../../catalog/cursor.js';

/**
 * Read-only catalog tools. Both return structuredContent (validated against outputSchema)
 * plus a short text version for clients that only read text.
 */
export function registerCatalogTools(server: McpServer, catalog: CatalogService): void {
  server.registerTool(
    'search_products',
    {
      title: 'Search products',
      description:
        'Search the store catalog with free text and filters (category, metal, purity, gemstone, price range in USD). ' +
        'Returns up to `limit` products and a next_cursor for more. Use get_product for full details.',
      inputSchema: searchProductsShape,
      outputSchema: searchProductsOutputShape,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args): Promise<CallToolResult> => {
      // The SDK validated the shape; the refine (min <= max) needs the full schema.
      const parsed = SearchProductsInput.safeParse(args);
      if (!parsed.success) return toolError(parsed.error.issues.map((i) => i.message).join('; '));
      try {
        const result = await catalog.search(parsed.data);
        const lines = result.items.map(
          (p) =>
            `- ${p.name} (${p.sku}) ${p.price.display}${p.in_stock ? '' : ' [out of stock]'} id=${p.id}`,
        );
        const text =
          result.total === 0
            ? 'No products matched. Try fewer filters or a wider price range.'
            : (result.match_mode === 'any_terms'
                ? 'No product matched all words, so these match some of them.\n'
                : '') +
              `${result.total} products matched. Showing ${result.items.length}:\n${lines.join('\n')}` +
              (result.next_cursor ? `\nMore results: next_cursor=${result.next_cursor}` : '');
        return { content: [{ type: 'text', text }], structuredContent: result };
      } catch (e) {
        if (e instanceof InvalidCursorError) return toolError(e.message);
        throw e;
      }
    },
  );

  server.registerTool(
    'get_product',
    {
      title: 'Get product',
      description:
        'Get full details of one product by id or SKU: description, weight, stock, tags and price.',
      inputSchema: getProductShape,
      outputSchema: productDetailShape,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args): Promise<CallToolResult> => {
      const parsed = GetProductInput.safeParse(args);
      if (!parsed.success) return toolError(parsed.error.issues.map((i) => i.message).join('; '));
      const product = await catalog.get(parsed.data);
      if (!product) return toolError(`Product not found: ${parsed.data.id ?? parsed.data.sku}`);
      const text =
        `${product.name} (${product.sku}) by ${product.brand}: ${product.price.display}. ` +
        `${product.description} Stock: ${product.stock_qty}.`;
      return { content: [{ type: 'text', text }], structuredContent: product };
    },
  );
}

/** Tool errors go back to the model as isError results (not protocol errors), so it can fix its call. */
function toolError(message: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text: message }] };
}
