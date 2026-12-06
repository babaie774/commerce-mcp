import {
  BadRequestException,
  Controller,
  Get,
  NotFoundException,
  Param,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import { GetProductInput, SearchProductsInput } from './catalog.schemas.js';
import { CatalogService } from './catalog.service.js';
import { InvalidCursorError } from './cursor.js';

/** Plain REST view of the catalog, used by the demo store. Agents use the MCP endpoint. */
@Controller('api/products')
export class CatalogController {
  constructor(private readonly catalog: CatalogService) {}

  @Get()
  async search(@Query() query: Record<string, string>) {
    const parsed = SearchProductsInput.safeParse({
      ...query,
      query: query.query ?? query.q, // accept ?q= as a short alias
      min_price: num(query.min_price),
      max_price: num(query.max_price),
      limit: num(query.limit),
      in_stock_only:
        query.in_stock_only === undefined ? undefined : query.in_stock_only !== 'false',
    });
    if (!parsed.success) throw new BadRequestException(z.prettifyError(parsed.error));
    try {
      return await this.catalog.search(parsed.data);
    } catch (e) {
      if (e instanceof InvalidCursorError) throw new BadRequestException(e.message);
      throw e;
    }
  }

  @Get(':idOrSku')
  async get(@Param('idOrSku') idOrSku: string) {
    const isUuid = z.uuid().safeParse(idOrSku).success;
    const input = GetProductInput.parse(isUuid ? { id: idOrSku } : { sku: idOrSku });
    const product = await this.catalog.get(input);
    if (!product) throw new NotFoundException(`Product not found: ${idOrSku}`);
    return product;
  }
}

function num(v: string | undefined): number | undefined {
  return v === undefined || v === '' ? undefined : Number(v);
}
