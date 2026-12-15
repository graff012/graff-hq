import { Module } from '@nestjs/common';
import { ResearchService } from './research.js';
import {
  MTPROTO_CHANNEL_CLIENT,
  TeleprotoChannelClient,
} from './mtproto-client.js';
import { MtprotoChannelService } from './mtproto-channels.js';

@Module({
  providers: [
    ResearchService,
    TeleprotoChannelClient,
    { provide: MTPROTO_CHANNEL_CLIENT, useExisting: TeleprotoChannelClient },
    MtprotoChannelService,
  ],
  exports: [MtprotoChannelService, MTPROTO_CHANNEL_CLIENT],
})
export class MtprotoModule {}
