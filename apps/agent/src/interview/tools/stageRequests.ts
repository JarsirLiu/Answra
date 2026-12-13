/**
 * Bot 提交的阶段交接请求：只存内存，Turn 结束后由宿主取走。
 * 请求不是用户消息、不写 transcript，也不由领域自己切阶段。
 */
export class InterviewStageRequests<T> {
  private readonly bySession = new Map<string, T>();

  record(sessionId: string, request: T): void {
    this.bySession.set(sessionId, request);
  }

  take(sessionId: string): T | undefined {
    const request = this.bySession.get(sessionId);
    if (request !== undefined) this.bySession.delete(sessionId);
    return request;
  }

  clear(sessionId: string): void {
    this.bySession.delete(sessionId);
  }
}
