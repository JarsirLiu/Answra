/** 办公室美术资产入口：色键抠出的桌子 sprite 与三个办公区的 2.5D 房间图。 */
import type { PetMode } from "@answra/shared";
import deskUrl from "./desk.png?url";
import conversationUrl from "./room-conversation.png?url";
import examUrl from "./room-exam.png?url";
import interviewUrl from "./room-interview.png?url";

export const OFFICE_DESK_URL = deskUrl;

export const OFFICE_ROOM_URL: Readonly<Record<PetMode, string>> = {
  conversation: conversationUrl,
  exam: examUrl,
  interview: interviewUrl,
};
