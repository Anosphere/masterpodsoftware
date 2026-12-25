import { Router } from 'express';
import { takePhotoUpload } from '../auth/photo-upload.js';
import { requireSetup } from '../auth/require-setup.js';
import {
  acceptInviteHandler,
  approveJoinHandler,
  createChatRoom,
  declineInviteHandler,
  declineJoinHandler,
  deleteMessageHandler,
  editMessageHandler,
  getChatPhotoHandler,
  getChatPublicKeysHandler,
  getChatRoomPicture,
  inviteToChatRoom,
  leaveChatRoom,
  listChatRooms,
  listMessagesHandler,
  listPublicChatRooms,
  markSeenHandler,
  recordChatTradeHandler,
  requestToJoinHandler,
  sendChatPhotoHandler,
  sendMessageHandler,
  setChatRoomPicture,
} from './chat.handlers.js';

/**
 * Chat feature router. All twenty-one routes are level "setup": a vouched pod
 * with chat keys. One of them, /send-chat-photo, takes a form upload,
 * which brings a photo as bytes (takePhotoUpload), and one,
 * /get-chat-photo, answers bytes.
 *
 * Mounted at the root in app.js, so the paths below are the full public
 * paths. Paths are lowercase kebab-case.
 */
export const chatRouter = Router();

chatRouter.post('/create-chat-room', requireSetup, createChatRoom);
chatRouter.post('/invite-to-chat-room', requireSetup, inviteToChatRoom);
chatRouter.post('/accept-invite', requireSetup, acceptInviteHandler);
chatRouter.post('/decline-invite', requireSetup, declineInviteHandler);
chatRouter.post('/request-to-join', requireSetup, requestToJoinHandler);
chatRouter.post('/approve-join', requireSetup, approveJoinHandler);
chatRouter.post('/decline-join', requireSetup, declineJoinHandler);
chatRouter.post('/leave-chat-room', requireSetup, leaveChatRoom);
chatRouter.post('/list-chat-rooms', requireSetup, listChatRooms);
chatRouter.post('/list-public-chat-rooms', requireSetup, listPublicChatRooms);
chatRouter.post('/set-chat-room-picture', requireSetup, setChatRoomPicture);
chatRouter.post('/get-chat-room-picture', requireSetup, getChatRoomPicture);
chatRouter.post('/list-messages', requireSetup, listMessagesHandler);
chatRouter.post('/send-message', requireSetup, sendMessageHandler);
chatRouter.post('/send-chat-photo', takePhotoUpload, requireSetup, sendChatPhotoHandler);
chatRouter.post('/get-chat-photo', requireSetup, getChatPhotoHandler);
chatRouter.post('/record-chat-trade', requireSetup, recordChatTradeHandler);
chatRouter.post('/edit-message', requireSetup, editMessageHandler);
chatRouter.post('/delete-message', requireSetup, deleteMessageHandler);
chatRouter.post('/mark-messages-seen', requireSetup, markSeenHandler);
chatRouter.post('/get-chat-public-keys', requireSetup, getChatPublicKeysHandler);
