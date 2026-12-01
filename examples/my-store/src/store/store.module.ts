import { Module } from '@nestjs/common';
import { OrdersController } from './orders.controller';

/**
 * The shop's own API under `/api/store/**`. EntriesService / PrivateEntriesService come from OpenCloudCmsModule
 * (global); `@CustomerAuth()` routes are authenticated by its auth guard.
 */
@Module({ controllers: [OrdersController] })
export class StoreModule {}
