import 'reflect-metadata';
import { DataSource, DataSourceOptions } from 'typeorm';
import { Product } from '../catalog/product.entity.js';
import { CreateProducts1765000000000 } from './migrations/1765000000000-create-products.js';
import { CreateOrders1765200000000 } from './migrations/1765200000000-create-orders.js';
import { AddOrderOwner1765400000000 } from './migrations/1765400000000-add-order-owner.js';

export const ENTITIES = [Product];
export const MIGRATIONS = [
  CreateProducts1765000000000,
  CreateOrders1765200000000,
  AddOrderOwner1765400000000,
];

export function dataSourceOptions(url: string): DataSourceOptions {
  return {
    type: 'postgres',
    url,
    entities: ENTITIES,
    migrations: MIGRATIONS,
    synchronize: false,
    logging: false,
  };
}

export function createDataSource(url: string): DataSource {
  return new DataSource(dataSourceOptions(url));
}
