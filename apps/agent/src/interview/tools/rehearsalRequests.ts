/** 资料整理者提交的“直接开始演练”请求；只存内存，Turn 结束后由宿主取走。 */
import { InterviewStageRequests } from "./stageRequests";

export interface InterviewRehearsalRequest {
  /** 用户想先聊/重点练的方向；只进入演练开场请求，不写 transcript。 */
  focus: string;
}

export class InterviewRehearsalRequests extends InterviewStageRequests<InterviewRehearsalRequest> {}
