/**
 * Event bus for inter-component communication
 */

type Handler<T> = (data: T) => void;
type Unsubscribe = () => void;

export class EventBus<EventMap extends Record<string, any> = Record<string, any>> {
  private handlers: Map<keyof EventMap, Set<Handler<any>>> = new Map();

  on<K extends keyof EventMap>(event: K, handler: Handler<EventMap[K]>): Unsubscribe {
    const handlers = this.handlers.get(event) ?? new Set();
    this.handlers.set(event, handlers);
    handlers.add(handler);

    return () => {
      handlers.delete(handler);
    };
  }

  emit<K extends keyof EventMap>(event: K, data: EventMap[K]): void {
    const handlers = this.handlers.get(event);
    if (!handlers) return;

    for (const handler of handlers) {
      try {
        handler(data);
      } catch (error) {
        console.error(`Error in event handler for ${String(event)}:`, error);
      }
    }
  }
}
