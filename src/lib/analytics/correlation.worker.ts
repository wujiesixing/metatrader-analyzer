import { tradeCorrelation, type TradeCorrelationRequest } from './tradeCorrelation.ts'

self.onmessage = (event: MessageEvent<TradeCorrelationRequest>) => {
  self.postMessage(tradeCorrelation(event.data))
}
