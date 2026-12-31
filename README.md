# masterpodsoftware

The masterpod: an Express 5 server on PostgreSQL that keeps the anoPods. It keeps each pod's public profile, its passkeys and its one live session, and it stores what a pod keeps private as ciphertext that it cannot open. It checks shapes, lengths, signatures and who may do what. It never moves anos: a transfer is built by the wallet and written by the validators.

What it keeps, feature by feature, is the list "Where things are" below: one line for each folder of `src/`.

## What this server sees

One row for each kind of thing: how this server holds it, and who is handed it. A change that puts something new in the clear adds its row here.

| What | How the server holds it | Who is handed it |
| --- | --- | --- |
| A pod's username, first and last name, selfie, whether it is vouched or can vouch, and the level that its anoScore gives it | in the clear | every pod with a session |
| A pod's id for its username, its session public keys, the credential ids of its passkeys | in the clear | anybody who asks, with no login; the credential ids to whoever knows the pod's id |
| A pod's chat public keys | in the clear | every pod that has finished its setup |
| A pod's notifications: what kind each is, what it is about, whether it is read, and for an anoCloudTool a username and the tool's title | in the clear | the pod itself |
| An open request to a seed to vouch: who asks whom | in the clear | the seed that is asked, with the requester's profile |
| A pod's key blobs, its identity blob, its chat key blob, each account's key blobs, an added passkey's locked copies | ciphertext that the server cannot open | the pod itself |
| The images and the texts of the two security buckets | ciphertext that the server cannot open | the pod itself; a moderator or an attestor on a case of the pod, who gets the bucket's key from the keyholders |
| Every chat message and every wrapped room key | ciphertext that the server cannot open, but for the messages of an event room, whose key it has | the members of the room |
| Who is in which room, who wrote when and how much, how far each member has read | in the clear | the members of the room |
| A public room's name, creator, number of members and picture | in the clear | every pod that has finished its setup |
| Which escrow trade belongs to which marketplace chat | in the clear | the members of that chat |
| The points of a pod's anoScore: which like, which follower, which approved member of which public room, which day of chatting in a public room and which marketplace chat's trade earned the pod how many points, from which pod and when; and the anoScore that they add up to | in the clear | nobody: no route answers them, the pod's own included. The level that the anoScore gives is in the pod's profile |
| That a marketplace chat's trade was released with no dispute, or that it earns no points; and the trade's two anos accounts and its amount, which a trader's wallet names | the first in the clear; the two accounts and the amount go into one question and are stored nowhere | three validators, picked by chance, are asked whether that one transfer is written; nobody else |
| A help request: who asked the moderators for help and when, where it stands, and which moderators started and ended the chat | in the clear, and an ended one for good | the pending and the current ones to every moderator, with how many are pending; a member's own, until it is ended, to that member; an ended one's id, state and member to the people in its chat |
| Which room is the help chat of which help request | in the clear | the people in that chat; every moderator while the help request is current |
| Which moderators have a help invite to a help chat, and the room key wrapped for each | the names in the clear, the key as ciphertext that the server cannot open | each moderator is told of its own invite alone, and takes its key when it joins |
| A video call in a chat: in which chat it runs or ran, who started it, when it started and when it ended | in the clear, and an ended one for good | the running one to the members of the chat. No picture and no sound of a call reaches this server: the wallets send them to the media server, a machine of its own that runs LiveKit, the open-source program that passes them on between the people in a call. This server writes no row for a person who joins |
| A pod's access token for a video call: the call's id and the pod's id, signed with the media server's secret | made at each start and each join, and stored nowhere | the pod itself, which shows it to the media server. The media server so learns which pods are in which call, and never which chat a call belongs to |
| Who was taken out of a running video call by the person who started it: the call's id and the pod's id | in the clear, until the call ends: its rows are then deleted | nobody. The media server is asked to put that pod out of the call, and this server refuses it that call from then on |
| An event: its name, its description, the moment for which it is set, who made it, its picture, and when it was cancelled and when it was over | in the clear, and for good | every pod that has finished its setup |
| Who is coming to an event: the members of its event room, which is the chat room of the people who are coming | in the clear, as the members of every room | the members of that room; every pod that has finished its setup is handed how many they are, and whether it is one of them |
| The key of an event room | the key itself, as the creator's wallet sent it with the event, and for good. With it this server can read what is written in that room and can decrypt a video call there, which it can do in no other chat | every pod that has finished its setup and asks for it while the event is on the list of events. Nothing is written about who asked |
| Which phones are to be told that an event has begun | in the clear, until the notification is sent, and for ten minutes at the most | nobody. A delivery service gets a notification that only the phone can open, which holds the event's name |
| A live stream of a site: which site is or was live, its post, when it started and ended and how it ended, how many were watching at the timer's last run, and after the end how many different members watched | in the clear, and an ended one for good | with its post: to every pod that has finished its setup for a business's site, to the owner and the followers for a personal site. No picture and no sound of a live stream reaches this server, and nothing of one is recorded |
| Who watches a running live stream: one row for each member, with the pod's id and a made-up id | in the clear, until the live stream ends: its rows are then counted and deleted | nobody. The media server and the wallets in a live stream are told the made-up id and the site's pod id, and never a viewer's pod id |
| A pod's access token for a live stream: the live stream's id and, for the streamer, the site's pod id or, for a viewer, the made-up id, signed with the media server's secret | made at each start and each time a live picture starts, and stored nowhere | the pod itself, which shows it to the media server |
| The stickers: the sets, the tags and the pictures | in the clear, the same for everybody | the lists to every pod that has finished its setup; a picture to anybody |
| A listing: its side, quantity, currency, country, price, status and owner | in the clear | every pod that has finished its setup |
| A DAO proposal, and every support and vote with the voter's username, weight and time | in the clear | every pod that has finished its setup |
| Who vouched for whom | in the clear | nobody |
| Who is appointed as a moderator or an attestor | in the clear | a pod's role to the pod itself and to anybody who asks by one of its anos accounts; every attestor to the attestors; the attestors on a dispute case to its two parties; every moderator to a moderator who starts a help chat |
| Which pod made which anos account | in the clear | the validators, and anybody else who asks by the account's id, with whether that pod is vouched and its role |
| An anos account's type and its signed creation | in the clear | the pod itself; the type also to the attestors, by lists of account ids |
| A pod's notes on its transactions | the ledger's facts in the clear, the private part as ciphertext | the pod itself |
| A pod's wallet settings and its memory file for Joy | ciphertext that the server cannot open | the pod itself |
| A message to Joy: the conversation, the opened memory file, a picture sent with it | they pass through in the clear and are stored nowhere | Anthropic or OpenAI, whichever answers; the description of a picture that Joy has made goes to OpenAI; OpenAI also gets a hash of the pod's id with each request |
| Joy's three files and her shared memory | in the clear, the same for every member | the company that answers |
| How many messages, tokens, web searches and pictures a pod used with Joy in her own chat on a day | in the clear, with no text and no picture | nobody |
| A keeper's photo | the photo's file arrives in the clear, as bytes, with the notes that a camera wrote into it; the redraw server draws the three kept sizes from it, which carry none of those notes and which this server then encrypts to the pod's own key; the encrypted file lies at Cloudflare and at Google, and this server keeps no photo and nothing of the file that came. A request as JSON, with three drawings in the place of the file, is taken too, and its drawings are drawn again | the redraw server, which gets the file, and the AI server, which gets the picture of 720 pixels, and which keep nothing; the two companies hold the file, which only the pod opens, and the people in a circle that the pod shares the keeper with, as the rows on anoShare below tell; the pod itself |
| What a keeper's row holds: the member's tags, the day and time the photo was taken, the place, the model's tags and text about the photo, and SigLIP 2's numbers | in the clear | the day and the tags to the pod itself; the place, the model's words and the numbers to nobody; at a search the tags and the model's words go to the AI server |
| A video keeper's video | the file that the phone hands over arrives in the clear, in parts, and each part is passed on to the converting server, which holds the file on its own disk, not encrypted, until it has converted it; nothing of it is written here. This server fetches the converted video, encrypts it in pieces under a key that it makes for that one video and keeps no copy of, and writes the encrypted file to Cloudflare and to Google; then the converting server deletes what it had | the pod itself, whose wallet alone can work the video's key out, and the people in a circle that the pod shares the video with, whose wallets are sent the key by the pod's wallet, as the rows on anoShare below tell; and this server while one of them plays the video, as the next row tells |
| The key of an encrypted video, during a play | the wallet of the pod that plays the video hands it over in a signed request at the start of a play; it lies in the play's row, in a table that is on the leading database server alone and in no backup, until the wallet says that the play is over, or five minutes after the player's last request, or thirty minutes after the start; bytes of a deleted row can stay on that server's disk for longer | this server, for that time: it decrypts the video as it sends it. Whoever names the play's 32 random bytes is sent the video while the play lasts |
| A video keeper's still picture, and its row | as a photo keeper's: the still picture, which the converting server takes from the video, one second after its start or at the moment that the member chose in the wallet, is drawn in three sizes by the redraw server and encrypted to the pod's own key; the row holds the member's tags, the day and time the video was filmed, the model's tags and text about the still picture and SigLIP 2's numbers, in the clear, and the video's length and size | as for a photo keeper |
| anoShare: which circles a pod has, who is in each and who is invited to it. A circle is a list of people with whom a pod shares keepers | in the clear | the pod whose circles they are. A person in a circle is told that the pod shares with them, and never which circle they are in |
| The name of a circle | ciphertext that the owner's wallet made and that the server cannot open | the owner |
| The secret of a circle, 96 bytes that the owner's wallet made | ciphertext that the server cannot open: one copy for the owner and one for each person in the circle, each encrypted by the owner's wallet to that pod's chat key | the pod that a copy is encrypted for |
| Which keeper is shared with which circle, and when | in the clear | the owner and the people in that circle. A shared keeper is not copied: its file stays the one that it is among the owner's keepers |
| The keys of a shared keeper: of its three sizes, and of a video keeper's video | ciphertext that the owner's wallet made with a key from the circle's secret and that the server cannot open | the owner and the people in that circle, whose wallets decrypt the keys and with them the sizes that this server hands them from the owner's file |
| The picture of 720 pixels of a keeper, when it is shared with its first circle | the owner's wallet hands the key of that size over in the signed request; this server reads the size from Cloudflare, decrypts it in its memory and has the AI server judge it; neither the key nor the picture is written to a table, a log or a disk. A keeper that is shared with a circle already is not checked again | the AI server, which keeps nothing |
| The key of a video keeper's video, when the video is shared with its first circle | the owner's wallet hands it over in the same request; it lies in the row of the video's check, in a table that is on the leading database server alone and in no backup, until the check has ended; a check that has not ended an hour after the request is given up when a server's timer next takes it, which is ten minutes after that hour at the latest; bytes of a deleted row can stay on that server's disk for longer | this server, for that time: it decrypts the video and passes it on to the converting server, which holds it on its disk, not encrypted, until it has taken six pictures from it; the redraw server and the AI server get the six pictures and keep nothing |
| Who likes which shared keeper | in the clear | nobody; the owner and the people in the circle are shown how many like it |
| A comment on a shared keeper: who wrote it and when | in the clear | the owner and the people in that circle |
| The text of a comment on a shared keeper | ciphertext that its writer's wallet made with a key from the circle's secret and that the server cannot open | the owner and the people in that circle |
| A video in a post of a business site | the file arrives and is converted as a video keeper's is. Six pictures from the converted video are drawn again by the redraw server and judged by the AI server, as a post's pictures are. Then this server writes the converted video into the database in pieces of one megabyte, not encrypted, with its still picture, and writes the post; then the converting server deletes what it had | every pod with a finished setup, through a play, while the post stands; the redraw server and the AI server, which get the six pictures and keep nothing |
| A video in a post of a personal site | as a business site's, up to the six pictures. Then this server encrypts the converted video in pieces, and its still picture, under a key that it makes for that one video and keeps no copy of, to a public key that the owner's wallet sent with the upload and whose private half the wallets of the owner and of the site's followers work out from the site's secret; the encrypted pieces and the encrypted still picture lie in the database | the site's owner and its followers, whose wallets can work the video's key out; and this server while one of them plays the video, as the row on the key tells; the redraw server and the AI server, which get the six pictures and keep nothing |
| A video in a chat: in a chat with one person, in a group chat or in a public room | the file arrives and is converted as a video keeper's is, and six pictures from the converted video are checked as a post's video's are, in a chat with one person as in a public room. Then this server encrypts the converted video in pieces, and its still picture, under a key that it makes for that one video and keeps no copy of, to a public key that the sender's wallet sent with the upload and whose private half the wallets of the chat's members work out from the room's key; the encrypted pieces and the encrypted still picture lie in the database until the sender deletes the video | the members of the chat, whose wallets can work the video's key out; and this server while one of them plays the video, as the row on the key tells; the redraw server and the AI server, which get the six pictures and keep nothing |
| Which chat a video was sent into, by which pod and when, how long it is and how many bytes it has | in the clear | the chat's members: the chat, the length and the bytes. Which message names the video only the message says, which this server cannot open, but for a message of an event room, whose key it has |
| A photo in a chat, in every kind of chat | it arrives in the clear, as bytes: the one drawing of 720 pixels that the wallet sends, a JPEG. The redraw server draws it again and the AI server judges that drawing, in a chat with one person as in a public room; a photo that the check stops is kept nowhere. Then this server encrypts the drawing to a public key that the sender's wallet sent with the photo and whose private half the wallets of the chat's members work out from the room's key and the photo's id; this server cannot, but for a photo of an event room, whose key it has. The encrypted photo lies in the database until its sender deletes its message, or until an ended help chat is deleted. While the image scanner is off, the wallet's own drawing is encrypted as it came, unchecked | the members of the photo's chat at that moment, whose wallets can work the photo's key out; the redraw server and the AI server, which get the drawing and keep nothing |
| Which chat a photo was sent into, with which message, by which pod and when, and how many bytes it has | in the clear, until the photo is deleted | a member of the photo's chat who asks for the photo of a message is handed the photo's id with it; a pod that has sent its photos of 24 hours is told that number and the moment at which it can send one more; a pod that sends a photo under an id that another photo has is told that the id is taken; nobody else |
| The videos of an edit of anoCut, the wallet's video editor, and the finished video | each file that the phone hands over arrives in the clear, in parts, and each part is passed on to the editing server, a machine of its own, which holds the files on its disk, not encrypted, converts and joins them, hears what is said in them with a model that runs on that machine, and makes the finished video; nothing of a video is written here. The editing server deletes an edit's files when the pod deletes the edit or begins another, when nothing has used the edit for 24 hours, and by itself 24 hours after anything last asked about it | the pod itself: this server reads the finished video from the editing server for a play, and whoever names the play's 32 random bytes is sent it while the play lasts, which is five minutes after the player's last request and thirty minutes after the start at the most |
| An edit's row: whose the edit is, where it stands, the member's clicks, the sentence that the member wrote for it, the two sentences that Google's model wrote about what its list of edits does and what could not be done, and the editing server's counts of what the finished video holds | in the clear, in an ordinary table: on all three database servers, in the write-ahead log and in the backups; the row is deleted with the edit, 24 hours after the edit was last used at the latest, unless the video is being made; the bytes of a deleted row can stay on the disks and in the backups for longer | the pod itself |
| A sentence of an edit, when it is read: the sentence, what is said in the videos as lines of text with their times, a small copy of the joined video without sound, and, for each picture of the library that the sentence asks for, one line about each of the thirty assets that the search found | they pass through in the clear and are stored nowhere here; the lines of the list of edits that the model writes are held in memory until the editing server has them | Google, whose model Gemini writes the lines and is asked to keep no request; the editing server gets the few English words that the model wrote for a wanted picture, for its own search of the library, and the lines. Nothing that names the pod goes to either of them. An edit of clicks alone goes to no model |
| A search of a pod's keepers: the sentence that was typed | it passes through in the clear and is stored nowhere | Anthropic, with the pod's own tags and the phone's date; the AI server gets the English words, or the sentence as it was typed |
| An anoTool, a small app of a member's own: its title, icon, page, fields and buttons with their instructions | in the clear | the pod itself; with each question that a button asks a model, Anthropic or OpenAI gets that button's instruction and, of the fields that its answer fills, the names, labels, kinds and choices |
| A tool's script: the JavaScript that Joy writes for a tool when the parts of its page cannot do what the member asked for | in the clear, as a tool's page; this server never runs it | the tool's own pod; OpenAI, when Joy writes the tool or reads it |
| What an entry of a tool says | it arrives in the clear, in a press that carries the tool's key; this server encrypts it with that key and writes ciphertext, which it cannot open without the key | the pod itself: this server opens it during a press that carries the key |
| What the entries of a tool say while the tool is in use, with the day and time of their photos | in the clear, in a table of their own from which PostgreSQL makes the tool's lists, until about five minutes after the tool was last used; no backup holds that table, and on the other database servers it is empty; bytes of a deleted copy can stay on the leading server's disk for longer | the pod itself |
| A tool's key | it arrives in a signed press, is used in memory for that press and is written nowhere | nobody |
| Which tool and which pod an entry belongs to, when it was saved and when it ends | in the clear | nobody; who saved an entry of an anoCloudTool and when, to the pods that are handed the entry |
| The photo of a tool's entry | it arrives in the clear in a press, as bytes: the photo's file for a tool that keeps the full photo, and for every other tool the one drawing of 720 pixels that the wallet sends (this server takes any JPEG, PNG or WebP file within a photo's limits there); the redraw server draws the two or three kept sizes from it, which this server then encrypts to the pod's own key, or in an anoCloudTool to the tool's; the encrypted file lies at Cloudflare and at Google, and this server keeps no photo. A press as JSON, with the sizes as drawings, is taken too, and its drawings are drawn again | the redraw server and the AI server, which keep nothing; the two companies hold the file, which only the pod's wallet can open; the pod itself |
| The day and the place of a tool's photo, the model's tags and text about it, and SigLIP 2's numbers | ciphertext under the tool's key, in the entry's row; the day and time also in the clear while the tool is in use, as told above | at a search by a sentence, the model's words and the entry's tags and choices go to the AI server; nothing else to anybody |
| A search of a tool's photos by a sentence | it passes through in the clear and is stored nowhere | Anthropic, with the phone's date and nothing that the tool saved; the AI server gets the English words, or the sentence as it was typed |
| The keys of the sizes of a tool's photo, at "Make it a keeper" | they arrive in a signed press, open that photo's sizes in memory and are written nowhere | nobody |
| A keeper that was made from a tool's photo | as every keeper: the photo encrypted to the pod's own key, and its row in the clear, with the day, the place, the model's words and the numbers | as every keeper |
| Which pod saved a photo into a tool, and when; which file belongs to which entry, and how long its sizes are | in the clear | nobody; who saved the entry of an anoCloudTool as told above |
| A question that a tool's button asks a model: the text of the tool's boxes, a photo that was just picked, and the model's answer | they pass through in the clear and are stored nowhere | Anthropic or OpenAI, by the button's row; OpenAI also gets a hash of the pod's id |
| A saved photo of a tool, at a question about it | its 720-pixel size is opened in memory with a key that the wallet hands over, and written nowhere | Anthropic or OpenAI, by the button's row |
| The key of the 720-pixel size of a tool's photo, at a question | it arrives in a signed press, is used in memory for that press and is written nowhere | nobody |
| How many questions a pod's tools asked each model on a day, and how many tokens and web searches Anthropic and OpenAI counted for them | in the clear, with no text and no photo | nobody |
| A layout of a tool's documents: its name, its HTML and its CSS | in the clear, as a tool's page | the tool's own pod; the AI server gets its HTML and its CSS, for a check and for a download |
| A description of a new layout, with the tool's title, the names, labels and kinds of its fields, and the names of its boxes, lists and pictures | they pass through in the clear and are stored nowhere | OpenAI, which also gets a hash of the pod's id; the AI server gets those names, and the fields' kinds, with the layout that it checks |
| What a document says: its title, the boxes' texts, which entries go with it, its copy of the layout, and for a document that stays as it was made its entries' values | it arrives in the clear, in a press that carries the tool's key; this server encrypts it with that key and writes ciphertext | the pod itself; the AI server, during a download, in the clear |
| A document's entries, their photos and a tool's own pictures, at a download | the entries' values are opened with the tool's key and the 720-pixel sizes with keys that the wallet hands over, in memory, and written nowhere | the AI server, which builds them into the Word file and keeps nothing; the pod itself, inside the file |
| A picture of a tool's own, at its upload | it arrives in the clear, as bytes: the wallet sends one drawing of 720 pixels, and this server takes any JPEG, PNG or WebP file within a photo's limits; the redraw server draws the two kept sizes from it, and they are encrypted by this server to the pod's own key, or in an anoCloudTool to the tool's; the encrypted file lies at Cloudflare and at Google | the redraw server, and for an anoCloudTool the AI server, which judges the picture, and which keep nothing; the two companies hold the file |
| Which tool and which pod a document, a picture and a row of typed words belong to, their moments, a picture's name and file, and a typed row's form name and length | in the clear | nobody; who made a document of an anoCloudTool and when, to the pods that may open it |
| Typed words: what stands in a form of a tool's page, or which entries of a list are ticked, before a button is pressed | bytes that the wallet encrypted with a key that this server is never handed | the pod itself |
| An anoCloudTool, an anoTool that several members use together: all that the rows above tell of an anoTool | as those rows say | where a row above says the pod itself, the pods that are in the tool, its owner's and those of the people who accepted an invitation: the script to whoever agreed to it, the entries, photos and documents as far as the tool's settings let each of them see them, and the typed words to the pod that typed them |
| The secret of an anoCloudTool, encrypted for each person in it and for each who is invited: every key of the tool comes out of it | ciphertext that the server cannot open | the pod that the copy is encrypted for, once it is in the tool |
| The public key to which an anoCloudTool's photos are encrypted, and the SHA-256 of the key of its entries | in the clear | nobody |
| What a person who is invited to an anoCloudTool is told before they answer: its title, icon and colour, whose it is, whether it has a script, and whether it sends texts or photos to an AI company | in the clear | the pod that is invited; in its notification the title and the username stay, also when it does not accept or is removed later |
| A tool of the anoStore, one folder of files that an approved maker made: its folder's name, its title, its one sentence, whether it is cloud enabled, and the text of its `about.md` | in the clear | every personal pod that has finished its setup |
| The files of a tool of the anoStore | in the clear, as rows of this database, a megabyte each | anybody who asks for a file by its address, with no login |
| That a pod added a tool of the anoStore, and when | in the clear, in the added tool's own row | the pod itself, and in an anoCloudTool the pods that are in it |
| The records of an added tool, which are everything that the tool saved, while the tool is in use and for an hour after its last use, by the default of its setting, with which pod wrote each record and when | in the clear, in an ordinary table: on all three database servers, in the write-ahead log and in the backups; the bytes of deleted rows can stay on the disks for longer | the pod itself, and in an anoCloudTool the pods that are in it, through the tool's page; that page is code of the tool's maker, which can connect to the internet |
| The blobs of an added tool: everything that it had saved at its last 10 closings, by the default of its setting | ciphertext under a key that this server makes to a public key and forgets, so that it cannot open a blob that it wrote; when each was made and how many records and bytes it holds, in the clear | a blob's head to the pods that use the tool, whose wallets work its key out; the blobs' moments to the tool's owner |
| A blob's key | it arrives in a signed request, opens that one blob in memory, and is written nowhere | nobody |
| Who is in an anoCloudTool and since when, and who is invited | in the clear | who is in it and since when to everybody in it; who is invited to its owner |
| Whether a person in an anoCloudTool agreed to its script and to its questions to an AI company | in the clear | nobody |
| Who changed an entry of an anoCloudTool last, and when | in the clear | the pods that are handed the entry |
| A message in the tool maker, where a member has Joy make or change a tool: the chat's words and the member's memory file | they pass through in the clear and are stored nowhere | OpenAI, which also gets a hash of the pod's id |
| How many messages a pod sent in the tool maker on a day, and how many tokens OpenAI counted for them | in the clear, with no text | nobody |
| What a pod has left of its two limits by cost, the tools limit and the total limit, in millionths of a US dollar, and the day up to which the days' amounts are added | in the clear, with no text | nobody: a pod learns of a limit only when it is refused at it |
| Where a pod's last message in the tool maker stands: whether it is about a new tool or which kept tool, whether Joy's work is under way and how it ended, and whether it wrote the draft | in the clear, until the pod's next message there and for 24 hours at the most | the pod itself |
| Joy's answer to a pod's last message in the tool maker | this server encrypts it to the pod's own key when Joy's work has ended and writes ciphertext, which it cannot open; until the pod's next message there and for 24 hours at the most | the pod itself |
| A draft, a tool that Joy made and that its member has not kept yet: its title, page, fields, buttons with their instructions, and layouts | in the clear, as every tool | the pod itself; OpenAI, when Joy reads it or hands it over; the AI server gets the layouts for their check, with the names of the tool's boxes, lists, fields and pictures |
| A kept tool, when its member has Joy change it | in the clear | OpenAI, when Joy reads it |
| How many entries and documents a tool holds | counted from rows that are in the clear | OpenAI, with the tool that Joy reads |
| Which pod kept a tool, and when | in the clear, for 24 hours | nobody |
| A business pod's kind and country | in the clear | the pod itself, the moderators and the attestors on its cases; every pod that has finished its setup once the business has a site |
| A business pod's registration number and the personal anoPod of the person behind it | in the clear | the pod itself; the moderators while a request or a report is open; the moderators and the attestors on a case of the pod |
| Until when a business pod's license is paid | in the clear | the pod itself; whether it is paid now, to every reader of its site; anybody can work the date out from the answers to the validators' question |
| A business site: its few lines, its posts and their pictures, how many follow it | in the clear | every pod that has finished its setup; a picture to whoever has its address |
| The record of prices of the business license | in the clear | a business pod: today's price and the next one |
| Who follows which business site | in the clear | nobody but the follower itself |
| A report about a business: who sent it, its words, how it was closed and by whom | in the clear | while it is open, the moderators, but for one who is the person behind that business; once it is closed, its sender is told the outcome and nobody the rest |
| A personal site: that it is there, its few lines, how many follow it | in the clear | every pod that has finished its setup |
| Who follows a personal site and who has asked to | in the clear | the site's owner |
| A personal site's post: its text | ciphertext, made by the owner's wallet | the owner and the followers |
| A personal site's post: its pictures | they arrive in the clear, are checked, and are then encrypted by this server to the site's key | the owner and the followers; the encrypted bytes to whoever has the address |
| A personal site's post: when it was written, how long its text is, how many pictures it has and their sizes | in the clear | the owner and the followers |
| The secret of a personal site's key, wrapped for the owner and for each follower | ciphertext that the server cannot open | the pod that the copy is wrapped for |
| Who likes which post | in the clear | nobody; a reader is told how many like a post and whether it does itself |
| Who wrote a comment under which post, and when | in the clear | whoever is handed the post |
| A comment's text on a business site | in the clear, and kept after the comment is deleted or taken down | whoever is handed the post, while the comment stands |
| A comment's text on a personal site | ciphertext, made by the writer's wallet | the owner and the followers |
| A pod's anoBox: its folders and their names, which post it moved or deleted, how far it has seen | in the clear | the pod itself |
| The account that a business picked to be paid into, and its pay buttons | in the clear | every reader of the site, while it can be paid on |
| A payment on a business site: who paid which business, how much, when and what for | in the clear | the business; the payer is told whether its own payment is complete |
| A recovery case: the lookup id, the contact email and phone, the events | in the clear | the moderators, and the person whose case it is; the lookup id, the status and the two approvals also to the attestors, on the pod's break-glass case |
| The shares that the keyholders post to a recovery case, and the recovery pod's key blob | ciphertext that the server cannot open | the person whose case it is, who is also handed the recovered pod's backup code blob once the case is approved |
| An attestor case: which accounts and pods it is about, who disputed, the signed sign-offs, and a trade case's lookup id until the case ends | in the clear | the attestors, and the parties for their own part |
| A dispute case's key and its evidence files | ciphertext that the server cannot open | the files to every attestor and to a party for its own; the wrapped key to each attestor that it is wrapped for, and only with it does a file open |
| The emails of a pod's security alerts | in the clear | the pod itself; the email company sees each address and the words of each alert |
| The phones of a pod's security alerts: delivery address, public key and secret | in the clear | nobody: the pod itself is told the hash of the address; a delivery service gets a notification that only the phone can open |
| The waiting transfers that the validators report | in the clear | the pod that made the account, as an alert |
| A picture for a public room or for a post, and a photo for a chat, while the image scanner is on | in the clear, for the seconds of the check | the redraw server and the AI server, which keep nothing |
| Which pods were active daily users on the current UTC day and on each of the two days before it: a pod's id and a day, with no time of day | in the clear, in an ordinary table: on all three database servers, in the write-ahead log and in the backups. The timer of the analytics deletes a day's rows from the database in the first hour of the third day after it; the backups hold them for longer | nobody: no row and no pod's id is handed out. The pods of `ANALYTICS_ANOPODS` are answered the three days' numbers |
| An edition of the news: for each country three papers of headlines, each headline with its description, its link and its site as the site's feed gave them, and the edition's pictures, which OpenAI's model drew | in the clear, the same for everybody, until the country's next edition takes its place | anybody who asks, with no login. A tool of the anoStore that shows the news asks from the member's browser, not through the wallet's servers: such a request names a country and a paper and no pod, and comes from the member's own internet address. This server writes no line for it; the doorman that hands it on writes one into its own log, with that address and the path |
| The items that the news program sends for an edition: the headlines, the descriptions and the links that the news sites' feeds listed since the edition before | they arrive in the clear and are held in memory while the edition is made; the headlines that the edition holds are written, the others nowhere | OpenAI, whose model puts the edition together and then draws its pictures, each from a description that the model wrote. Nothing of a pod goes with them |
| The lookup id of a person who asks for a challenge to open a recovery case | used for one question and not stored | nobody |
| The key that a passkey gives, a pod's encryption key, its backup code, its chat private key, any room key but an event room's, any bucket key, a site's secret | never sent to this server; a request that carries the passkey's key is refused | nobody |

Who is asking is always taken from the checked signature, never from a field of the request.

## Requirements

- Node.js 24.7.0 or newer: ML-DSA-87 and ML-KEM-1024 are built in from that version on
- PostgreSQL 17 or newer, running locally

## Getting started

```bash
npm install
cp .example.env .env     # fill it in
npm run db:setup         # role, database, schema
npm start
```

Then open <http://localhost:3100>.

## Scripts

How a script works, what it refuses and how it ends is told in the comment at the top of its file in `scripts/`.

| Command | What it does |
| --- | --- |
| `npm start` | Runs the server; it loads `.env`. |
| `npm run dev` | The same, and starts again when a file changes. |
| `npm run db:setup` | Makes the role, the database and its schema; it can be run again on a live database. Another env file can be named. |
| `npm run db:reset` | Drops the database and sets it up again: everything in it is lost. For a development machine. |
| `npm run make-super-seed -- <id>` | Genesis: makes the pod with this id a super seed. |
| `npm run appoint -- <id> <role>` | Appoints the pod with this id as `moderator` or `attestor`, or to stake for `validator` or `masterPod`. |
| `npm run revoke -- <id>` | Ends the pod's appointment; its row stays on record. A moderator is also taken out of the help chats. |
| `npm run small-selfies -- look` | The one-time job that makes the stored selfies small: `look` writes nothing, `write` in its place writes. |
| `npm run stickers -- look <folder>` | Puts the stickers of a folder into the database: `look` says what it would write, `write` in its place writes, all or nothing. |
| `npm run anostore -- look <folder>` | Puts a tool of the anoStore, one folder of files, into the database, or updates the tool that has the folder's name: `look` says which it would be, what a run would write and every fault; `write` in its place puts a new tool up and `update` updates one, each all or nothing. |
| `npm run joy-files -- look <folder>` | Puts Joy's three files into the database: `look` says what is new or changed, `write` in its place writes, all or nothing. |
| `npm run license-price` | Prints the record of prices of the business license; with a first day and a price it writes a price whose first day is still ahead, with `remove` it takes one out. |
| `npm run make-alert-push-key -- <file>` | Makes this server's key for the phones' delivery services: one line for `.env` in a file that only its owner reads, and it prints the public half. |

## Who may call what

Every route is a `POST` with a JSON body, except nine `GET`s: `GET /` and `GET /health`, the three that each answer a picture, the two that each answer a range of a video, the one that answers a file of a tool of the anoStore, and the one that answers a paper of the news. Two of the `POST`s, `/add-keeper` and `/press-anotool-button`, also take a form upload, for a request that carries a photo; a third, `/send-chat-photo`, takes nothing else, because its request always carries a photo; and a fourth and a fifth, `/add-video-part` and `/add-anocut-part`, take nothing else, each for one part of a video's file (see "The request envelope"). One `POST`, `/get-chat-photo`, answers bytes in the place of JSON when it hands out a photo. Each route's row in the part "Routes" names its level.

| Level | Meaning |
| --- | --- |
| none | No signature of a session. Some of these carry a signature of their own: a new pod and an unlock by the session keys inside them, the finish of a recovery by the backup code's keys, a validator's report by the validator's key. One carries a secret of its caller: the one that takes the news program's items. |
| session | Signed by the pod's current session keys, in the envelope below. Vouched or not. |
| vouched | session, and the pod is vouched. |
| setup | vouched, and the pod has finished its setup, so it has chat keys. |
| recovery | Signed by a recovery pod's current session keys: the same envelope with the case's id in place of the pod's. |
| moderator | session, and the pod holds a live appointment as a moderator. The stake is not checked here: the keyholders check it. |
| attestor | session, and the pod holds a live appointment as an attestor. The stake is not checked here: the validators and the keyholders check it. |
| analytics | session, and the pod is one of the pods that the analytics page is for: the setting ANALYTICS_ANOPODS names them. |

A row that names two levels asks for both: `setup and moderator` is a pod that has finished its setup and holds a live appointment as a moderator. One row names two levels with "or", because the level of its route hangs on the body: `/search-anopods` asks for `session` when its body says `canVouch`, and for `setup` when it does not.

Failing a level: `400` for an envelope of the wrong shape or a nonce of the wrong length, `401` for anything else wrong with the signature or the session, `403 anopod not vouched`, `403 setup not complete`, `403 not a moderator`, `403 not an attestor`, `403 not for this anopod`. Other errors are `{ error: '<reason>' }` with `400` for a bad shape or value, `403` for a caller who may not do this, `404` for a thing that does not exist, `409` for a conflict with what is already there, `410` for a thing that can no longer be used (a code that ran out), `413` for a photo of more bytes or more pixels than this server takes, `422` for a picture that the image scanner stopped, `429` for too many in a given time, and `503` for a part of the server that is not set up or cannot reach what it needs.

### The request envelope

A pod has one live session: the ephemeral P-256 and ML-DSA-87 key pair on its `anopods` row, registered by `/create-anopod` or `/unlock` and replaced by the next unlock. A session request is

```json
{
  "payload": {
    "anopodId":  "<hex 32 bytes>",
    "path":      "/send-vouch-request",
    "timestamp": "2026-10-24T18:00:00.000Z",
    "nonce":     "<hex 16 to 32 bytes>",
    "body":      { "anopodIdTo": "<hex>" }
  },
  "signatures": { "ecdsa": "<hex 64>", "mldsa": "<hex 4627>" }
}
```

A request that carries a photo is a form upload (`multipart/form-data`) in the place of the JSON: its first part, `request`, is this envelope as JSON, and its second part, `photo`, the photo's bytes as they are. The envelope's `body` names the photo by `photoBytes`, its number of bytes, and `photoSha256`, the SHA-256 of those bytes as 64 hex characters, so the two signatures cover the photo. `/add-keeper`, `/press-anotool-button` and `/send-chat-photo` take such a request, and no other route does. `/add-video-part` and `/add-anocut-part` take a form upload of the same form for one part of a video's file: its second part is `part`, and the envelope's `body` names it by `partBytes` and `partSha256`. The checks below run when the part `photo` begins, and a photo of a request that fails them is not kept: its bytes are thrown away as they come. The answer comes when the whole request has arrived; a body whose type names no boundary between the parts, which no browser sends, is answered at once (`src/auth/photo-upload.js`, with the package `multer`).

Both signatures are over the RFC 8785 canonical bytes of `payload` (`canonicalize` on both ends). `src/auth/require-session.js` checks, in order: the shape, the pod exists, the session has not expired (`EPHEMERAL_KEY_HOURS`), `path` is this route, `timestamp` is within `TIMESTAMP_WINDOW_SECONDS` of the server clock, both signatures verify, and `nonce` is new (`401 replay` otherwise). `body` is the route's own object, an empty object where a route has none. Who is asking always comes from the verified signature, never from the body. A request that passes these checks makes its pod an active daily user of the current UTC day: the process that answers it writes the pod's row to `active_daily_users`, unless it has already sent that statement for the pod on that day, which it keeps in a list in its own memory (`src/analytics/active-daily-users.js`). The request does not wait for the statement. `/get-active-daily-users` alone makes nobody an active daily user.

Ids are 32 random bytes, hex on the wire, `BYTEA` in the database; the id of a message in the tool maker is 16 bytes, which its wallet makes. Byte strings are hex (base64 accepted) except images and the WebAuthn JSON, which are base64 / base64url as the browser produces them.

## Routes

One row for each route: its path, its level, one sentence. A route is a `POST` unless its row says `GET`. The body, the checks, the refusals and the answer are in the comment above the route's function, in the folder's service file, and in the function. The tables stand under the folder of `src/` that answers them.

### app.js and health/

| Route | Level | What it does |
| --- | --- | --- |
| `GET /` | none | Answers the program's name as plain text. |
| `GET /health` | none | Says whether the database answers, with the time of the round trip and how long the process that answers has run. |

### auth/

| Route | Level | What it does |
| --- | --- | --- |
| `/challenge` | none | Hands out a single-use WebAuthn challenge for one of six purposes; for a new pod it also makes the pod's id. |

### anopods/

| Route | Level | What it does |
| --- | --- | --- |
| `/create-anopod` | none | Makes a pod, a person's or a business's: profile, selfie, first passkey and first session. |
| `/unlock` | none | Opens a session with one of the pod's passkeys and answers the blobs that the wallet unwraps. A passkey used at the analytics page is taken for that page's pods alone. |
| `/check-username` | none | Says whether a username follows the rule and is free. |
| `/get-anopod-id` | none | The id of the anoPod with a username, with no login: the wallet's page for a lost passkey asks it. |
| `/get-anopod-session-keys` | none | A pod's current session public keys and when they run out, for the keyholders' check of who is asking. |
| `/check-anopod-status` | session | The caller's state: vouched, setup, role, buckets, business facts, new anoBox posts, what is live, its anoShare number, a moderator's pending help requests. |
| `/get-anopod-profile` | session | A pod's public profile with its selfie and the level that its anoScore gives it. |
| `/search-anopods` | session or setup | The pods whose name or username holds a typed text, with no selfie: with `canVouch` the pods that can vouch, without it the pods with a finished setup. |
| `/complete-setup` | vouched | Stores the pod's key blobs, its backup code keys, its chat keys and its identity blob, once. |

### passkeys/

| Route | Level | What it does |
| --- | --- | --- |
| `/add-passkey` | setup | Adds a passkey to the caller's pod, after a fresh tap of one it has, with the new passkey's own locked copies of the pod's two keys. |
| `/list-passkeys` | setup | The caller's passkeys by credential id: the main one, then the added ones, the oldest first. |
| `/check-signing-passkey` | none | For the signing servers: whether a passkey answer is from a passkey of the pod that made an account and answers the given challenge. |

### vouching/

| Route | Level | What it does |
| --- | --- | --- |
| `/search-usernames` | session | One pod by its exact username, with its selfie and whether it can vouch. |
| `/send-vouch-request` | session | The caller asks a seed to vouch for it; a business pod is refused. |
| `/list-vouch-requests` | vouched | The open requests addressed to the caller, a seed, each with the requester's profile. |
| `/approve-vouch-request` | vouched | Records the vouch: one super seed or two seeds make the requester vouched, and a super seed's approval also makes it a seed. |
| `/decline-vouch-request` | vouched | Drops the request and notifies the requester. |

### business/

| Route | Level | What it does |
| --- | --- | --- |
| `/request-business-vouch` | session | A business pod asks the moderators for approval and names the personal anoPod of the person behind it. |
| `/list-business-vouch-requests` | moderator | The open requests of business pods, the oldest first, each with the business's facts and the anoPod it names. |
| `/approve-business-pod` | moderator | A moderator approves a business pod's request; the second approval, by another moderator, vouches the pod. |
| `/decline-business-pod` | moderator | A moderator declines a business pod's request; the pod is notified and can ask again. |

### license/

| Route | Level | What it does |
| --- | --- | --- |
| `/check-fund-payment` | none | For the validators: a yes or a no to a payment to the fund before a validator takes it; today the payment of a business license. |
| `/check-business-license` | setup | A business pod's license: reads the pod's payments from a validator, writes the date it is paid until, and answers what can be paid now. |

### sites/

| Route | Level | What it does |
| --- | --- | --- |
| `/list-sites` | setup | The sites of the business pods or the personal sites, the most followed first, or the sites that the caller follows. |
| `/get-site` | setup | One site with its few lines; a business's also with the account to pay into and its pay buttons; the caller's own also with the numbers for a video. |
| `/list-site-posts` | setup | A site's posts, the newest first; a personal site's posts go to its owner and its followers alone. |
| `/follow-site` | setup | The caller follows a business's site from now on; a personal site is followed by a request to its owner. |
| `/unfollow-site` | setup | The caller no longer follows the site, a business's or a person's. |
| `/report-business` | setup | A report about a business, in the caller's own words, for the moderators. |
| `/set-site-about` | setup | The owner of a site sets the few lines about itself; a business only while its license is paid. |
| `/create-site-post` | setup | The owner of a site writes a post: a text and up to four pictures, checked before they are stored. A post with a video is written by the videos' timer. |
| `/edit-site-post` | setup | A new text for a post of the caller's own site; the pictures stay. |
| `/delete-site-post` | setup | The owner deletes a post of its own site, with its pictures and its video; no route hands it out again. The post of a running live stream ends that live stream. |
| `/list-business-reports` | moderator | The open reports about businesses, the oldest first, but for those about the caller's own business. |
| `/close-business-report` | moderator | One moderator closes a report as upheld or dismissed; an upheld one starts the business's three months again. |
| `/take-down-site-post` | moderator | A moderator takes a single post of a business's site down; the business is notified. The post of a running live stream ends that live stream. |
| `GET /site-post-picture/:postId/:number` | none | One picture of a post that stands; a personal site's picture is handed out as it is stored, encrypted. |
| `/create-personal-site` | setup | A personal anoPod makes its site, once: the public halves of the site's key and the owner's wrapped copy of its secret. |
| `/request-site-follow` | setup | The caller asks to follow a personal site; its owner is notified. |
| `/list-site-follow-requests` | setup | The open requests to follow the caller's own personal site, the oldest first. |
| `/approve-site-follow` | setup | The owner of a personal site approves a request and hands over the site's secret, wrapped to the pod that asked. |
| `/reject-site-follow` | setup | The owner of a personal site rejects a request; the pod that asked is notified and can ask again. |
| `/list-site-followers` | setup | The pods that follow the caller's own personal site, the one approved last first. |
| `/remove-site-follower` | setup | The owner of a personal site takes a follower out; that pod is handed no post of the site any more. |
| `/like-site-post` | setup | The caller likes a post that it is handed, once; answers how many like the post. |
| `/unlike-site-post` | setup | The caller takes its like back. |
| `/list-site-comments` | setup | The comments under a post, the newest first, each followed by the replies under it. |
| `/create-site-comment` | setup | A comment under a post, a text or a sticker; only the site's own pod writes a reply to a comment. |
| `/delete-site-comment` | setup | A comment's writer deletes it, or the site's own pod deletes any comment on its site, with the replies under it. |
| `/take-down-site-comment` | moderator | A moderator takes a single comment on a business's site down, with the replies under it. |

### site-payments/

| Route | Level | What it does |
| --- | --- | --- |
| `/set-site-pay-account` | setup | A business pod picks the anos account of its own that it is paid into on its site, or takes the pick away. |
| `/create-site-pay-button` | setup | A business pod whose license is paid makes a pay button: what a payment is for and what one of it costs. |
| `/edit-site-pay-button` | setup | New words and a new amount for one of the caller's pay buttons. |
| `/delete-site-pay-button` | setup | A business pod deletes one of its pay buttons. |
| `/start-site-payment` | setup | The payer's wallet names a payment before it sends the transfer, and this server writes it as processing. |
| `/confirm-site-payment` | setup | The payer's wallet asks whether its payment is complete; this server asks three validators. |
| `/list-site-payments` | setup | A business pod's Payments page in one answer: the account it picked, its pay buttons and its payments, the newest first. |

### anobox/

| Route | Level | What it does |
| --- | --- | --- |
| `/list-anobox` | setup | The posts of the caller's anoBox, the newest first, or the posts that the caller moved into one folder. |
| `/mark-anobox-seen` | setup | Raises the caller's mark of how far it has seen its anoBox, and answers how many posts are new above it. |
| `/move-anobox-post` | setup | Moves a post that the caller holds into a folder of the caller's, or back to the anoBox. |
| `/delete-anobox-post` | setup | Deletes a post from the caller's anoBox or from a folder; the post stays on its site. |
| `/list-anobox-folders` | setup | The caller's folders by name, each with how many posts it holds. |
| `/create-anobox-folder` | setup | Makes a folder of the caller's, by its name. |
| `/rename-anobox-folder` | setup | A new name for a folder of the caller's. |
| `/delete-anobox-folder` | setup | Deletes a folder of the caller's; the posts in it go back to the anoBox where they can. |

### notifications/

| Route | Level | What it does |
| --- | --- | --- |
| `/list-notifications` | session | The caller's notifications, the newest first: all of them, or only the unread, the newer, the older or those of some kinds. |
| `/mark-notifications-read` | session | Marks notifications read: the ones named, or every unread one up to a number. |

### security/

| Route | Level | What it does |
| --- | --- | --- |
| `/add-to-security-bucket-one` | vouched | Stores encrypted images in the caller's bucket one, under the bucket key that the request names. |
| `/add-to-security-bucket-two` | vouched | Stores encrypted images and texts in the caller's bucket two, under the bucket key that the request names. |
| `/list-security-records` | vouched | Everything in both buckets of the caller, each row with the id of its bucket key. |

### chat/

| Route | Level | What it does |
| --- | --- | --- |
| `/create-chat-room` | setup | Makes a private or a public room, with the creator's own wrapped room key; a private one can be about a listing or an attestor case. |
| `/invite-to-chat-room` | setup | Invites a pod into a room, with the room key wrapped to it; a help chat and an event room take no invite. |
| `/accept-invite` | setup | The invited pod joins the room and takes its wrapped key. |
| `/decline-invite` | setup | Drops an invite. |
| `/request-to-join` | setup | The caller asks to join a public room, or an old marketplace room while its listing is open. |
| `/approve-join` | setup | The room's creator lets a requester in, with the room key wrapped to it. |
| `/decline-join` | setup | Drops a request to join. |
| `/leave-chat-room` | setup | The caller leaves a room. Its creator does once a help chat has ended, or an event is over or cancelled; nobody leaves a marketplace chat or a running help chat. |
| `/list-chat-rooms` | setup | The caller's rooms, its open invites and the join requests on its rooms: all of it, with the numbers for a video in a chat, or only what changed after a number. |
| `/list-public-chat-rooms` | setup | The public rooms, those with the most members first, or those whose name holds a word. |
| `/set-chat-room-picture` | setup | The creator of a public room gives it a picture, which is checked before it is stored; so does the creator of an event room, until the event has begun. |
| `/get-chat-room-picture` | setup | A public room's picture, or an event room's, which is the event's, for any pod at this level. |
| `/list-messages` | setup | A room's messages after a position, or the newest before one, for its members; edits and deletes are rows among them. |
| `/send-message` | setup | Stores a message of a member, as ciphertext; refused in a marketplace chat whose listing is closed and in a help chat that has ended. |
| `/send-chat-photo` | setup | Stores a member's photo with its message: the photo is checked, drawn again and encrypted to a key that the chat's wallets work out; 50 a pod in 24 hours. |
| `/get-chat-photo` | setup | Hands a member of a photo's chat the photo of one message, as bytes: the photo's id and the encrypted photo. |
| `/record-chat-trade` | setup | The seller of a marketplace chat records that an escrow trade belongs to this chat, before the trade's transfer is sent. |
| `/edit-message` | setup | A member gives a message of its own a new text, until 15 minutes after it was sent. |
| `/delete-message` | setup | A member deletes a message of its own, and with it the photo that the message was sent with. A video that the message names is deleted by `/delete-video`. |
| `/mark-messages-seen` | setup | Records how far the caller has read in a room. |
| `/get-chat-public-keys` | setup | The chat public keys of up to 50 pods that have finished their setup. |

### help/

| Route | Level | What it does |
| --- | --- | --- |
| `/request-help` | setup | The caller asks the moderators for help: its help request is written as pending, unless it has one that is not ended. |
| `/get-help-request` | setup | The caller's own help request that is not ended; for a current one, who started the chat, when, and the chat. |
| `/list-help-requests` | moderator | How many help requests are pending and how many current, and the oldest of each, 20 unless the request names a number. |
| `/list-help-chat-keys` | setup and moderator | The chat public keys of the member who asked and of every other pod on the moderator list, for the start of a help chat. |
| `/start-help-chat` | setup and moderator | Starts a pending help request's chat: the caller and the member are in it, and every other moderator gets a help invite. |
| `/join-help-chat` | setup and moderator | The caller, who has a help invite, joins the chat of a current help request. |
| `/end-help-chat` | moderator | Ends the chat of a current help request: nobody writes in it any more, and the member can ask again. |

### calls/

| Route | Level | What it does |
| --- | --- | --- |
| `/start-chat-call` | setup | A member starts a video call in a chat with one person or a group chat, or joins the running one. In an event room only the creator starts one; its members are told. |
| `/join-chat-call` | setup | A member of the chat joins the call that is running in it; refused when the media server no longer has the call, and when the call is full. |
| `/remove-chat-call-person` | setup | The person who started a running call takes another person out of it; that person cannot join that call again. |
| `/mute-chat-call-person` | setup | The person who started a running call turns another person's microphone off; that person can turn it on again. |
| `/end-chat-call` | setup | The person who started a running call ends it for everybody: the media server closes it, and its end is written. |

### live/

| Route | Level | What it does |
| --- | --- | --- |
| `/start-live-stream` | setup | The owner of a site starts a live stream on it or comes back into the running one: the live stream, the media server's address, the streamer's access token. |
| `/announce-live-stream` | setup | Writes the live stream's post, once the media server says that the streamer is in the room and sends; the post then arrives in the followers' anoBoxes. |
| `/watch-live-stream` | setup | A viewer's access token, asked when a live picture is about to start; refused when the live stream has ended or is full, and for a personal site's without a follow. |
| `/end-live-stream` | setup | The owner ends the live stream of its own site: the end, how many different members watched, and the room is closed for everybody. |

### events/

| Route | Level | What it does |
| --- | --- | --- |
| `/create-event` | setup | Makes an event with a name, a description and a moment, and its event room, with that room's key itself; a pod has ten events on the list at the most. |
| `/update-event` | setup | The creator gives an event another name, description and moment, until it has begun; the members of its room are told of another moment. |
| `/cancel-event` | setup | The creator cancels an event, until it has begun; the members of its room are told, and the room stays a chat room. |
| `/list-events` | setup | The events on the list: those whose video call runs first, then by moment, by newest or by how many are coming; all, or the caller's own and those it comes to. |
| `/get-event` | setup | One event with its description, also a cancelled one and one that is over. |
| `/get-event-room-key` | setup | The key of an event room itself, for any pod at this level, while the event is on the list. |
| `/join-event` | setup | The caller comes to an event that is on the list: it is written into the event room, with the room's key wrapped for it by its own wallet. |

### stickers/

| Route | Level | What it does |
| --- | --- | --- |
| `/list-stickers` | setup | Every set of stickers with its stickers' numbers and tags, as text with no picture. |
| `GET /sticker-picture/:set/:number` | none | One sticker's picture. |

### marketplace/

| Route | Level | What it does |
| --- | --- | --- |
| `/create-listing` | setup | A listing of anos for a fiat currency; a pod has ten open listings at the most. |
| `/close-listing` | setup | The owner closes its listing; the chats about it stay, and take no new message. |
| `/list-listings` | setup | The listings by side, currency, country and status, or the caller's own, sorted and paged. |
| `/get-listing` | setup | One listing by its id, open or closed. |

### anoscore/

| Route | Level | What it does |
| --- | --- | --- |
| `/confirm-chat-trade` | setup | A trader's wallet says that the anos of a marketplace chat's trade were released; on three validators' yes both traders earn points. |

### anos-accounts/

| Route | Level | What it does |
| --- | --- | --- |
| `/create-anos-account` | setup | Records an anos account that the pod made: its type, its key blobs and its signed creation. |
| `/mark-anos-account-submitted` | setup | Records that a validator answered the creation of one of the caller's accounts. |
| `/list-anos-accounts` | setup | The caller's anos accounts, the oldest first, each with one key blob and its creation. |
| `/store-first-key-blob` | setup | Stores the first key blob of one of the caller's accounts, once. |
| `/get-anos-account` | none | For the validators: the pod that made an account, whether it is vouched, and its role. |

### wallet-memory/

| Route | Level | What it does |
| --- | --- | --- |
| `/add-noted-transaction` | setup | Records the caller's note on a ledger transaction: the ledger's facts in the clear, the private part as ciphertext. |
| `/update-noted-transaction` | setup | Replaces the private part of one of the caller's notes. |
| `/remove-noted-transaction` | setup | Deletes one of the caller's notes. |
| `/list-noted-transactions` | setup | The caller's notes in a range of dates, the newest first. |
| `/get-wallet-settings` | setup | The caller's wallet settings, one blob of ciphertext, and when it was set. |
| `/set-wallet-settings` | setup | Stores the caller's wallet settings blob whole. |

### joy/

| Route | Level | What it does |
| --- | --- | --- |
| `/ask-joy` | setup | A message to Joy, the wallet's AI: the conversation goes to the company whose model answers, and the answer comes back as a stream. |
| `/get-joy-memory` | setup | The caller's memory file for Joy, one blob of ciphertext, and when it was set. |
| `/set-joy-memory` | setup | Stores the caller's memory file blob whole. |

### keepers/

| Route | Level | What it does |
| --- | --- | --- |
| `/list-keeper-tags` | setup | The caller's own tags for its keepers, the most used first, the limits of keepers and of a photo's file, and how many keepers it can still save now. |
| `/add-keeper` | setup | Saves one photo as a keeper: its file comes as bytes in a form upload, and its three sizes are drawn, encrypted to the pod's own key and written to two buckets. |
| `/list-keepers` | setup | The caller's keepers, the newest first by the day each photo was taken, 30 at a time, each with its encrypted thumbnail. |
| `/get-keeper` | setup | One size of one of the caller's keepers, encrypted, as it lies in the keeper's file. |
| `/search-keepers` | setup | A search of the caller's keepers by a typed sentence, which Anthropic translates; by words, ten keepers an answer, the model's picks first; "Show more" brings ten more. |

### videos/

A video that a member keeps, a video keeper, a video in a post of a site, and a video in a chat. Off while `VIDEO_CONVERT_URL` is not set.

| Route | Level | What it does |
| --- | --- | --- |
| `/start-video-upload` | setup | Starts the upload of one video, for a video keeper, a post on the caller's site, with its text, or a chat, and ends the caller's other unfinished uploads. |
| `/add-video-part` | setup | Takes one part of the phone's file, as bytes in a form upload, and passes it on to the converting server; nothing of it is written here. |
| `/get-video` | setup | Where a video stands: an upload of the caller's own or for a chat that the caller is in, or a saved video that the caller is handed, with its length, head and still picture. |
| `/start-video-play` | setup | Starts a play of a video that the caller is handed: for an encrypted video the wallet hands the video's key over, and the answer is the play's address. |
| `/end-video-play` | setup | Ends a play of the caller's own, and with it the key that this server held for it. |
| `/delete-video` | setup | The sender of a chat's video deletes it for everybody: its pieces, its row and the plays of it; one that is still on its way is ended. Answers while videos are off too. |
| `GET /video-play` | none | A range of a play's video, 2 MB at the most, read from Cloudflare or the database and decrypted if encrypted; the play's 32 random bytes, in a header, let a request in. |

### anocut/

anoCut, the wallet's video editor: up to five videos, edited into one by the editing server. Off while `ANOCUT_URL` is not set; an edit takes a sentence while `GEMINI_API_KEY` is set. An edit whose sentence cannot be read fails: no video is made from the clicks alone.

| Route | Level | What it does |
| --- | --- | --- |
| `/get-anocut` | setup | What the editor's page needs when it opens: whether an edit takes a sentence, the limits, the library's categories, and the caller's edit. |
| `/get-anocut-edit` | setup | Where the caller's edit stands: its videos as the editing server has them, the step of its making, and the finished video's facts. |
| `/start-anocut-video` | setup | Before the first part of a video of an edit: where that video stands. A pod's first video writes its edit's row; a new edit takes the old one's place. |
| `/add-anocut-part` | setup | Takes one part of the phone's file, as bytes in a form upload, and passes it on to the editing server; nothing of it is written here. |
| `/remove-anocut-video` | setup | Takes one video out of the caller's edit. |
| `/start-anocut-edit` | setup | Has the edit made, with the clicks and maybe one sentence; a sentence counts toward the total limit by cost, and Google's model reads it later. |
| `/list-anocut-face-effects` | setup | Up to twelve face effects of one category of the library, with their small pictures, taken by chance among those not shown yet. |
| `/start-anocut-play` | setup | Starts a play of the finished video of the caller's edit: the answer is the play's address. The download reads from it too. |
| `/end-anocut-play` | setup | Ends a play of the caller's own. |
| `/delete-anocut-edit` | setup | Deletes the caller's edit in whatever state: its files on the editing server, its row and its plays. |
| `GET /anocut-play` | none | A range of a play's finished video, 2 MB at the most, read from the editing server; the play's 32 random bytes, in a header, let a request in. |

### anoshare/

A member shares keepers with their anoCircles, the lists of people that a member makes. For a personal anoPod; off while keepers are. A shared video is played by the routes of `videos/`, and its check runs in the videos' timer.

| Route | Level | What it does |
| --- | --- | --- |
| `/list-anoshare` | setup | What the anoShare page shows: the caller's own circles, each with its name as ciphertext, the members who share with the caller, and the invitations to the caller. |
| `/create-anocircle` | setup | Makes a circle of the caller's own: its id, the caller's copy of its secret and its name as ciphertext, all made by the wallet. |
| `/rename-anocircle` | setup | Gives a circle of the caller's own a new name, as ciphertext. |
| `/delete-anocircle` | setup | Deletes a circle of the caller's own, with the people in it and the likes and comments on what was shared with it; the keepers stay. |
| `/list-anocircle-people` | setup | Who is in a circle of the caller's own, and who is invited to it, 30 of each at a time. |
| `/invite-to-anocircle` | setup | Puts a person into a circle of the caller's own, with their copy of its secret: asked once if they are in none of the caller's circles, else in it at once. |
| `/withdraw-anocircle-invite` | setup | Takes back an invitation to a circle of the caller's own that is not answered yet. |
| `/remove-from-anocircle` | setup | Takes a person out of a circle of the caller's own; they are told nothing, and a play of a shared video that they have under way is ended. |
| `/answer-anocircle-invite` | setup | The caller's yes or no to a member who wants to share keepers with it: one answer, whichever of that member's circles invite the caller. |
| `/leave-anocircles` | setup | The caller leaves every circle of one member and is no longer handed what that member shares; the member is told nothing. |
| `/get-keeper-heads` | setup | The first 1,601 bytes of each size of one of the caller's keepers, and of a video keeper's video, from which the wallet works out their keys. |
| `/share-keeper` | setup | Shares one of the caller's keepers with circles of its own, with its keys as the wallet encrypted them for each. A first share goes through the picture check. |
| `/unshare-keeper` | setup | Takes one of the caller's keepers out of circles: its likes and comments there are deleted, and the keeper stays. |
| `/list-keeper-circles` | setup | Which circles one of the caller's keepers is shared with, and whether its video is being checked. |
| `/list-shared-keepers` | setup | The keepers that one member shares with the caller, the one shared last first, 30 at a time, each with its encrypted thumbnail and its encrypted keys. |
| `/get-shared-keeper` | setup | One size of one shared keeper, encrypted, as it lies in its owner's file: for the owner and for the people in the circle that it is shared with. |
| `/like-shared-keeper` | setup | The caller likes a shared keeper from now on; the answer says how many like it. |
| `/unlike-shared-keeper` | setup | The caller takes its like of a shared keeper back. |
| `/list-shared-keeper-comments` | setup | The comments on a shared keeper, the newest first, each text as ciphertext, with how many like the keeper and whether the caller does. |
| `/create-shared-keeper-comment` | setup | Writes a comment on a shared keeper, its text as the wallet encrypted it; the keeper's owner is notified. |
| `/delete-shared-keeper-comment` | setup | Deletes a comment on a shared keeper: its writer, or the owner of the keeper. |

### anotools/

| Route | Level | What it does |
| --- | --- | --- |
| `/list-anotools` | setup | The caller's kept tools, the added ones among them, and the anoCloudTools that it is in, each with its id, title, icon and colour, and the open invitations; no draft. |
| `/get-anotool` | setup | One tool, whole: what makes it up, its layouts' names, typed words and a photo's limits; what a person has yet to agree to; or where an added tool's data store stands. |
| `/press-anotool-button` | setup | One press of a button of a tool that the caller uses, which runs its anoSkill: on entries, a keeper, a document, a layout, a picture, or a question to a model. |
| `/get-anotool-photos` | setup | One size of the photos of up to 30 entries of a tool, each encrypted, as it lies in the photo's file. |
| `/get-anotool-photo-heads` | setup | The first 1,601 bytes of each size of the photos of up to 30 entries: the wallet works a size's key out from them. |
| `/delete-anotool` | setup | Deletes one tool of the caller's, a draft too, with all of it, for everybody in it; the timer deletes its entries and pictures, and an added tool's data goes at once. |
| `/get-anotool-document` | setup | One document of a tool, opened with the tool's key: its texts, its layout, its entries' values, their sums and their count. |
| `/download-anotool-document` | setup | The Word file of one document: its photos are opened with keys that the wallet hands over, and the AI server's builder makes the file. |
| `/delete-anotool-document` | setup | Deletes one document of a tool, in an anoCloudTool the caller's own, or any for its owner; its entries and their photos stay. |
| `/get-anotool-pictures` | setup | The own pictures of a tool: each one's small size, encrypted, and the first 1,601 bytes of its 720-pixel size. |
| `/save-anotool-typed` | setup | Writes what a member typed into a form of a tool's page, or ticked in a list, as bytes that this server cannot open; with no bytes, deletes the row. |
| `/ask-tool-maker` | setup | A message to Joy in the tool maker, answered as a stream: her work goes on when the wallet goes away, and a tool that passes the check becomes the pod's draft. |
| `/get-tool-maker-message` | setup | Where the caller's last message in the tool maker stands, with Joy's answer to it, encrypted to the pod's own key. |
| `/stop-tool-maker` | setup | The caller stops its message in the tool maker that is under way: its process reads the stop within 5 seconds, and a draft that was written stays. |
| `/get-anotool-draft` | setup | The caller's draft, the tool that Joy made and that is not kept yet; what keeping a change would do; and whether the pod can keep a new tool now. |
| `/keep-anotool` | setup | Keeps the caller's draft: a new tool becomes a kept tool, within the pod's two limits, and a change is written into the kept tool that it changes. |
| `/invite-to-anocloudtool` | setup | The owner of an anoCloudTool invites a vouched member to it, with the tool's secret encrypted for them; the member gets a notification. |
| `/withdraw-anocloudtool-invite` | setup | The owner takes back an invitation that has no answer yet. |
| `/answer-anocloudtool-invite` | setup | A yes or a no to an invitation; with a yes, what the caller agreed to: the tool's script and its questions to an AI company. Its owner gets a notification. |
| `/list-anocloudtool-people` | setup | Everybody in an anoCloudTool, with their profiles and since when; for its owner also the open invitations. |
| `/leave-anocloudtool` | setup | Takes the caller out of somebody else's anoCloudTool; what they saved stays in it. |
| `/remove-from-anocloudtool` | setup | The owner takes a person out of an anoCloudTool; from their next request on nothing of the tool is handed to them. They get a notification. |

### anostore/

The anoStore: tools that approved makers made, each one folder of files that `npm run anostore` puts into the database and updates there. A member adds one, and what the added tool saves is its data store.

| Route | Level | What it does |
| --- | --- | --- |
| `/list-anostore` | setup | The tools of the anoStore, the newest first: each one's id, folder, title and one sentence, and whether it is cloud enabled. |
| `/get-anostore-tool` | setup | One tool of the anoStore, with the text of its `about.md` as its maker wrote it. |
| `/add-anostore-tool` | setup | The caller adds a tool of the anoStore, alone or, a cloud-enabled one, as an anoCloudTool; it counts toward the pod's tools. |
| `/anostore-data` | setup | One request of an added tool's page to its data store: get, list, find, count or write records, or ask what somebody else changed. |
| `/open-anostore-data` | setup | Opens a closed data store: the wallet hands the newest blob's key over, and this server writes the blob's records as rows again. |
| `/list-anostore-saves` | setup | The blobs of an added tool, the newest first, each with its moment and its head; for the tool's owner alone. |
| `/restore-anostore-save` | setup | The owner has an earlier blob restored: the open records become a blob first, then the chosen blob's records take their place. |
| `GET /anostore-file/*path` | none | One file of a tool of the anoStore, or a range of it, by the folder's name and the file's path, with its `ETag`; `304` when the request names that `ETag`. |

### recovery/

| Route | Level | What it does |
| --- | --- | --- |
| `/open-recovery-case` | none | A locked-out person opens a recovery case and its recovery pod: the lookup id, a contact email and phone, and a new passkey. |
| `/unlock-recovery-pod` | none | Opens a recovery session on a return visit, with the recovery passkey. |
| `/get-recovery-pod` | recovery | The person's view of their case: its status, the events they may see and the shares that the keyholders posted. |
| `/complete-recovery-case` | recovery | The person closes the case once they are back in; final. |
| `/receive-recovery-share/:caseId` | none | A keyholder posts a banker's share for a recovery case, and it is stored as posted. |
| `/recover-with-backup-code` | none | The finish: with a proof by the backup code's keys, the recovery passkey becomes the pod's and the lost device's session ends. |
| `/list-recovery-cases` | moderator | The recovery cases by status, the newest first. |
| `/get-recovery-case` | moderator | One case: its row, the pod's profile and selfie, every event, the shares received and the banker packet. |
| `/list-case-security-records` | moderator | The rows of one security bucket of the case's pod, as ciphertext; the view is written down as an event. |
| `/schedule-recovery-case` | moderator | Records the video call of a case: its time and its link. |
| `/sign-off-recovery-case` | moderator | A moderator's signed verdict on a case; the second approval, by another moderator, approves the case. |
| `/dismiss-recovery-case` | moderator | Closes a case with a reason and a note; final. |
| `/rotate-backup-code` | setup | Replaces the pod's backup code keys and blob, with a proof by the current code's keys. |
| `/store-break-glass-blob` | setup | Stores a recovered break-glass seed, as ciphertext, on one of the caller's anos accounts. |

### attesting/

| Route | Level | What it does |
| --- | --- | --- |
| `/list-attestors` | attestor | Every attestor pod that has finished its setup, with its chat public keys. |
| `/list-anos-account-profiles` | attestor | Turns up to 200 account ids into people: each account's type and the profile of the pod that made it. |
| `/list-attestor-cases` | attestor | The trade cases and the dispute cases by status, the newest first. |
| `/get-trade-case` | attestor | One case on an assisted trade: its row, the sender's profile and selfie, and every event. |
| `/get-dispute-case` | attestor | One case on a disputed escrow: both parties, the caller's wrapped case key, every event and the evidence of both sides. |
| `/list-trade-case-security-records` | attestor | The rows of one security bucket of the sender's pod, as ciphertext; the view is written down as an event. |
| `/open-trade-case` | attestor | Opens a case on an assisted trade that waits for attestations, and notifies the sender's pod. |
| `/open-dispute-case` | attestor | Opens a case on a disputed escrow, with the case key wrapped to every attestor pod, and notifies both parties. |
| `/schedule-attestor-case` | attestor | Records the video call of a case of either kind and notifies the parties. |
| `/share-case-key` | attestor | A holder of a dispute case's key wraps it for an attestor who was appointed after the case was opened. |
| `/sign-off-trade-case` | attestor | An attestor's signed attestation on a trade case; the second, by another attestor, decides the case. |
| `/sign-off-dispute-case` | attestor | An attestor's signed verdict on a dispute case; the second of the same value, by another attestor, decides the case. |
| `/mark-attestor-case-sent` | attestor | Records that the stored sign-offs were posted to a validator, and what it answered. |
| `/dismiss-attestor-case` | attestor | Closes a case of either kind with a reason and a note; final. |
| `/list-my-cases` | setup | The cases in which the caller's pod is a party, trades and disputes, the newest first. |
| `/get-my-case` | setup | The person's view of one of their cases: the events they may see and, for a dispute, their own evidence. |
| `/share-lookup-id` | setup | The person hands the attestors their lookup id on a trade case. |
| `/add-dispute-evidence` | setup | A party adds evidence files to a dispute case, each as ciphertext. |

### break-glass/

| Route | Level | What it does |
| --- | --- | --- |
| `/file-break-glass-moves` | setup | The finish of a recovery files its break-glass moves: for each, the old account, the new account and the transfer's id. |
| `/list-my-break-glass-moves` | setup | The caller's break-glass cases with their moves and the events that the person may see. |
| `/list-break-glass-cases` | attestor | The break-glass cases by status, the newest first, each with its moves. |
| `/get-break-glass-case` | attestor | One case: the recovery case's two approvals, the person's profile and selfie, the moves and every event. |
| `/list-break-glass-case-security-records` | attestor | The rows of one security bucket of the person's pod, as ciphertext; the view is written down as an event. |
| `/schedule-break-glass-case` | attestor | Records the video call of a case and notifies the person. |
| `/sign-off-break-glass-case` | attestor | An attestor's signed attestations, one for each move of the case; the second attestor's decide the case. |
| `/mark-break-glass-case-sent` | attestor | Records that the stored attestations were posted to a validator, and what it answered. |
| `/dismiss-break-glass-case` | attestor | Closes a case with a reason and a note; final. |

### dao/

| Route | Level | What it does |
| --- | --- | --- |
| `/create-dao-proposal` | setup | Posts a DAO proposal in plain text, with a snapshot of every pod's DAO votes, read from a validator. |
| `/support-dao-proposal` | setup | Supports a pending proposal with the caller's weight, once; enough support opens the vote. |
| `/vote-dao-proposal` | setup | Votes for or against an open proposal with the caller's weight, once. |
| `/list-dao-proposals` | setup | The pending, the open or the decided proposals, the newest first, with their sums and the caller's own part. |
| `/get-dao-proposal` | setup | One proposal with its text. |
| `/list-dao-votes` | setup | The supports or the votes of a proposal, the newest first: every vote is public. |

### alerts/

| Route | Level | What it does |
| --- | --- | --- |
| `/list-alert-settings` | setup | The caller's security alerts: its emails and its phones, and this server's public key for the phones. |
| `/add-alert-email` | setup | Adds an email to the caller's alerts and sends it a six-digit code. |
| `/confirm-alert-email` | setup | The code typed back: the email counts from here. |
| `/remove-alert-email` | setup | Sets a confirmed email to come off a month from now; one that was never confirmed goes at once. |
| `/keep-alert-email` | setup | An email that was set to come off stays. |
| `/add-alert-phone` | setup | Adds a phone to the caller's alerts: what its browser handed over when notifications were allowed. |
| `/remove-alert-phone` | setup | Sets a phone to come off a month from now. |
| `/keep-alert-phone` | setup | A phone that was set to come off stays. |
| `/report-waiting-transfers` | none | For the validators: a signed report of transfers that have started to wait; the first report alerts the pod that made the account. |

### analytics/

| Route | Level | What it does |
| --- | --- | --- |
| `/get-active-daily-users` | analytics | For the analytics page: how many pods were active daily users on the current UTC day and on each of the two days before it. |

### news/

| Route | Level | What it does |
| --- | --- | --- |
| `/make-news-edition` | none | For the news program, with its secret: takes one country's items from the news sites' feeds, and then makes that country's edition from them. |
| `GET /news/:country/:paper` | none | One paper of a country's edition: its headlines in their order, with its `ETag`; `304` when the request names that `ETag`. Any page may read it. |
| `GET /news-picture/:id` | none | One picture of an edition. Any page may read it. |

## Tables

`db/schema.sql` is the whole schema, built from nothing, and `npm run db:setup` applies it. Every table and every column has its comment there (`\d+ <table>` in psql shows it), with the columns, the checks and why. There are no foreign keys: the services keep the references straight.

| Table | One row is |
| --- | --- |
| `anopods` | one pod: its profile, its main passkey, its one live session, whether it is vouched, and its setup blobs and keys. |
| `added_passkeys` | one passkey that a pod added after its first, with its own locked copies of the pod's two keys. |
| `public_selfies` | one pod's selfie, in the clear. |
| `challenges` | one single-use WebAuthn challenge. |
| `nonces` | one nonce that was seen on a signed request: a second request with it is a replay. |
| `active_daily_users` | one pod that was an active daily user on one UTC day: its wallet sent a signed request on that day. It holds no time of day, and the timer of the analytics deletes it. |
| `vouch_requests` | one open request to a seed to vouch. |
| `vouches` | one approved vouch; never changed. |
| `seeds` | one pod that may vouch because a super seed vouched for it. |
| `super_seeds` | one pod that the genesis script made a super seed. |
| `appointments` | one appointment of a pod: as a moderator, as an attestor, or to stake for validator or masterPod; a revoked row stays. |
| `business_pods` | one business pod: the business's facts, where its approval by the moderators stands, and until when its license is paid. |
| `license_prices` | one price of the business license: what one month costs from a given moment on. |
| `notifications` | one event that a pod should hear about; read, never deleted. |
| `security_images` | one encrypted image of a security bucket, with the id of its bucket key; never changed. |
| `security_info` | one encrypted text of security bucket two, with the id of its bucket key; never changed. |
| `chat_rooms` | one chat room: private, public or an old marketplace room; a private one can be about a listing or an attestor case, or be a help chat or an event room. |
| `chat_room_members` | one member of one room, and how far it has read. |
| `chat_hpke` | one member's wrapped key of one room. |
| `chat_room_invites` | one open invite, carrying the wrapped room key. |
| `chat_room_join_requests` | one open request to join a room. |
| `chat_room_messages` | one message as ciphertext, or one edit or delete of one; no row is ever changed, and none removed but with an ended help chat. |
| `chat_photos` | one photo of a chat, encrypted, with its message, its chat and its sender; removed when its message is deleted, and with an ended help chat. |
| `chat_room_pictures` | one public room's picture, or one event room's, which is the event's, in the clear. |
| `chat_room_trades` | one escrow trade of a marketplace chat: the id of the trade's transfer and the chat it belongs to. |
| `chat_trade_text_cut` | the table's one row: the message position up to which a chat's trade is still found by an id in a message's text. |
| `anoscore_points` | one thing that earned a pod points of its anoScore: a like, a follower, a room member, a day of chatting or a trade. |
| `anoscore_levels` | one pod's anoScore, the sum of its points that are older than 48 hours under the daily cap, and its level. |
| `anoscore_trades` | one marketplace chat's trade that a wallet asked about: when the validators were last asked, and whether this server is done. |
| `anoscore_start` | the table's one row: the moment from which a marketplace chat's trade can earn points. |
| `help_requests` | one help request of a member to the moderators: who asked, where it stands, who started and ended its chat; never deleted. |
| `help_invites` | one moderator's help invite to one help chat: the room key wrapped for it, until it joins, the chat ends or it is revoked. |
| `chat_room_calls` | one video call in a chat: the chat, who started it, when it started and when it ended; never deleted. |
| `chat_room_call_removals` | one person who was taken out of a running video call; deleted when the call ends. |
| `site_live_streams` | one live stream of a site: the site, its post, when it started and ended, how many were watching and how many watched; never deleted. |
| `site_live_stream_viewers` | one member who watches a running live stream, with a made-up id; deleted when the live stream ends. |
| `events` | one event: who made it, its event room and that room's key, its name, its description, its moment, and when it was cancelled and when it was over; never deleted. |
| `event_pushes` | one phone that is to be told that an event has begun; deleted when the notification is sent, and after ten minutes. |
| `sticker_sets` | one set of stickers, with its place in the row of sets. |
| `stickers` | one sticker: its set, its number, its place in the set and its picture. |
| `sticker_tags` | one tag of one sticker: a word that brings the sticker up while a person types. |
| `listings` | one marketplace listing of anos for a fiat currency. |
| `anos_accounts` | one anos account that a pod made: its type, its key blobs and its signed creation; never deleted. |
| `noted_transactions` | one note of a pod on a ledger transaction: the ledger's facts in the clear, the private part as ciphertext. |
| `wallet_settings` | one pod's wallet settings, as one blob of ciphertext. |
| `joy_memories` | one pod's memory file for Joy, as one blob of ciphertext. |
| `joy_usage` | one pod's use of Joy in her own chat on one day: messages, tokens, web searches and pictures, with no text and no picture. |
| `joy_files` | one of the files that Joy reads with her tool: its name and its whole text, in the clear. |
| `keepers` | one keeper, a photo or a video that a pod keeps: the name of its encrypted pictures' file, its day and place, and what the two models made of it. |
| `keeper_tags` | one tag that a member put on one keeper, in the clear. |
| `video_uploads` | one upload of a video: whose it is, what for, the bytes that arrived, where it stands, a keeper's chosen moment, a post's text until the post is written, a chat's video's chat. |
| `videos` | one saved video: which keeper, post or chat it belongs to, its length and size, the head for an encrypted one's key, a keeper's file name, a post's or a chat's still picture. |
| `video_pieces` | one piece of a post's video or of a chat's, a megabyte of it: encrypted for a personal site and for a chat, not encrypted for a business site. |
| `video_plays` | one play that is under way: the video and, for an encrypted one, its key, which the wallet handed over for this play; unlogged, so on the leading database server alone. |
| `anocut_edits` | one pod's edit of anoCut: where it stands, the clicks, the sentence, what Google's model said of it, and the finished video's facts; deleted 24 hours after its last use. |
| `anocut_plays` | one play of an edit's finished video that is under way; unlogged, so on the leading database server alone. |
| `anocircles` | one circle of a pod, a list of people with whom it shares keepers: its owner, its name as ciphertext and the owner's copy of its secret. |
| `anocircle_people` | one person in a circle, or one invitation to it: the person, their copy of the circle's secret, when they were invited and when they said yes. |
| `shared_keepers` | one keeper that is shared with one circle: the keeper's keys as the owner's wallet encrypted them for the circle, and its numbers of likes and comments there. |
| `shared_keeper_likes` | one pod's like of one shared keeper. |
| `shared_keeper_comments` | one comment on one shared keeper: who wrote it, when, and its text as ciphertext. |
| `shared_video_checks` | one check of a shared video that is under way: the video's key, which the wallet handed over, and the circles that wait; unlogged, so on the leading database server alone. |
| `anoshare_numbers` | one pod's number of anoShare, raised at every change of anoShare that concerns the pod; the wallet reads it with the pod's status. |
| `anotools` | one tool: its title, icon and colour, its page as HTML and CSS, its script, its libraries, its fields and its two settings; or the tool of the anoStore that it was added from. |
| `anotool_buttons` | one button of a tool: the name that it carries in the page, the anoSkill that it calls and that anoSkill's settings. |
| `anotool_entries` | one entry that a tool saved: what it says as ciphertext under the tool's key, and whose it is, when it was saved and when it ends. |
| `anotool_photo_saves` | one photo, or one picture of a tool's own, that a pod saved into a tool in the last 24 hours: the day's count of photos is read from these rows. |
| `anotool_timer` | the table's one row: up to when the timer of the anoTools has looked for entries that come within 30 days of their end. |
| `anotool_usage` | one pod's questions to the two models on one day: how many its tools asked each model, and the tokens and the web searches that the two companies counted for them. |
| `anotool_layouts` | one layout of a tool's documents: its name, and what a document looks like as HTML and CSS, in the clear. |
| `anotool_documents` | one document that a tool made: its title and its content as ciphertext under the tool's key, and whose it is, when it was saved and when it ends. |
| `anotool_pictures` | one upload of a picture of a tool's own, such as a logo: its name, the name of its encrypted file, the two lengths, and when it ended. |
| `anotool_typed` | what a member typed into one form of a tool's page, or ticked in one list, and has not saved yet: bytes that this server cannot open. |
| `anocloudtools` | what makes a tool an anoCloudTool, for several members: its photos' public key, its key's SHA-256, fields once its owner's alone, and the numbers of its changes. |
| `anocloudtool_people` | one person in an anoCloudTool, the owner too: the tool's secret encrypted for them, since when they are in it, and what they agreed to. |
| `anocloudtool_invites` | one invitation to an anoCloudTool that waits for its answer, with the tool's secret encrypted for the person invited. |
| `anotool_drafts` | one draft, a tool that Joy made for a pod and that is not kept yet: which tool it is, which kept tool it changes, and the moment of Joy's last change. |
| `anotool_keeps` | one tool that a pod kept in the last 24 hours: the day's count of kept tools is read from these rows. |
| `tool_maker_usage` | one pod's messages in the tool maker on one day: how many it sent, and the tokens that OpenAI counted for them, with no text. |
| `cost_limits` | one pod's two limits by cost: what it has left of its tools limit and of its total limit, and the day up to which the days' amounts are added. |
| `tool_maker_messages` | one pod's last message in the tool maker: what it is about, where it stands, and Joy's answer as ciphertext; deleted 24 hours after the message came. |
| `anotool_readable_copies` | one tool that is in use and has a readable copy of its entries: the hash of the key that it was made with, and when it was last used. |
| `anotool_readable_entries` | one entry of such a tool, in the clear: its values, from which PostgreSQL makes the tool's lists; deleted five minutes after the tool was last used. |
| `anostore_tools` | one tool of the anoStore: its folder's name, its title, its one sentence, whether it is cloud enabled, and the text of its `about.md`. |
| `anostore_files` | one file of a tool of the anoStore: its path inside the folder, its length and the SHA-256 of its bytes. |
| `anostore_file_pieces` | one piece of such a file, 1,048,576 bytes at the most, in the clear. |
| `anostore_data` | one added tool's data store: whether it is open, how many bytes it holds, the number of its last change, and when it was last used. |
| `anostore_records` | one record of an open data store, in the clear: its name, its value as JSON, who wrote it and when; deleted when the data store closes. |
| `anostore_removed` | one name of a record that was deleted from an open data store, kept to tell the others in the tool; deleted when the data store closes. |
| `anostore_blobs` | one blob, an added tool's whole data at one moment, encrypted: its head, its key's check, and how many records, bytes and pieces it has. |
| `anostore_blob_pieces` | one piece of such a blob, as ciphertext that this server cannot open without the blob's key. |
| `recovery_cases` | one recovery case: the lookup id, the pod that is recovered, the contact email and phone, and the status. |
| `recovery_pods` | one case's recovery pod: the recovery passkey, its session, and the hybrid key that the bankers encrypt shares to. |
| `recovery_shares` | one share that a keyholder posted to a case, as posted. |
| `recovery_events` | one thing that happened to a recovery case; never changed. |
| `assisted_trades` | one attestor case on an assisted trade. |
| `escrow_disputes` | one attestor case on a disputed escrow. |
| `escrow_dispute_keys` | one attestor pod's wrapped copy of a dispute case's key; deleted when the case ends. |
| `escrow_dispute_evidence` | one evidence file of a party to a dispute case, as ciphertext. |
| `attestor_events` | one thing that happened to a trade, dispute or break-glass case, the signed sign-offs among them; never changed. |
| `break_glass_cases` | one recovery case whose finish filed break-glass moves, as the attestors see it. |
| `break_glass_moves` | one break-glass move: its transfer's id, the old account and the new account of the same type. |
| `dao_proposals` | one DAO proposal: its text, its proposer, its status, its times and its result; never deleted. |
| `dao_votes` | one pod's support or vote on one proposal, with the pod's weight at the time; public. |
| `dao_snapshot_weights` | one pod's DAO votes in a proposal's current snapshot. |
| `alert_emails` | one email that a pod's security alerts go to, in the clear. |
| `alert_phones` | one phone that a pod's security alerts go to: its delivery address, its public key and its secret. It is also told that an event which the pod is coming to has begun. |
| `alert_transfers` | one report of a waiting transfer by the validators, keyed by the hash of its facts. |
| `alert_messages` | one message to one email or one phone, written with the event it reports; it holds no address. |
| `sites` | the few lines that the owner of one site wrote about itself, in the clear. |
| `site_posts` | one post of a site: a business's with its text in the clear, a person's with an empty text; never deleted. |
| `site_post_texts` | the text of one post of a personal site, as ciphertext. |
| `site_post_pictures` | one picture of a post: a business's in the clear, a person's encrypted to the site's key. |
| `site_follows` | one follower of one site; for a personal site with the follower's wrapped copy of the site's secret. |
| `site_follow_requests` | one open request to follow a personal site. |
| `personal_sites` | one personal site: the public halves of its key and the owner's wrapped copy of the key's secret. |
| `business_reports` | one report about a business: who sent it, its words in the clear and, once it is closed, the outcome. |
| `site_post_likes` | one pod's like of one post. |
| `site_post_comments` | one comment or reply under a post: its text in the clear on a business's site, as ciphertext on a person's. |
| `site_post_counts` | the two numbers of one post: how many like it, and how many comments stand under it. |
| `site_pay_accounts` | the anos account that one business picked to be paid into on its site. |
| `site_pay_buttons` | one pay button of a business's site: what a payment is for and what one of it costs. |
| `site_payments` | one payment on a business's site, written before its transfer is sent: processing, then complete. |
| `anobox_folders` | one folder of a pod's anoBox: whose it is and its name. |
| `anobox_posts` | what one pod did with one post of its anoBox: moved it into a folder, or deleted it. |
| `anobox_marks` | how far one pod has seen its anoBox. |
| `news_editions` | the edition of the news that one country has: its date and whether it is the morning's or the evening's. |
| `news` | one headline of one paper of a country's edition: its place, its description, its link, its site, whether it is red, and its picture. |
| `news_pictures` | one picture of a country's edition, a JPEG that OpenAI's model drew. |

The counters, which are sequences. No route reads one itself.

- `chat_change_seq` numbers the changes of the chat lists: five columns of the chat tables take its values.
- `notification_seq` numbers the notifications.
- `site_post_seq` numbers the posts of all sites.
- `site_comment_seq` numbers the comments under the posts of all sites.
- `site_payment_seq` numbers the payments on the business sites: once when a payment begins and once more when it is complete.

## Settings

One env file, `.env`, holds everything that the process needs. `npm start` loads it, `src/config/env.js` reads it once at the start, and a missing or wrong setting stops the start. The checks of a setting and why it is there are in the comment above it in that file. The largest JSON body that the server takes is worked out from `MAX_IMAGES_PER_REQUEST` and `MAX_IMAGE_BYTES` (`src/app.js`). A photo that travels as bytes in a form upload may have `MAX_PHOTO_BYTES`.

| Setting | Default | What it sets |
| --- | --- | --- |
| `NODE_ENV` | `development` | Read at the start; nothing in this program acts on it. |
| `PORT` | `3100` | The port that the server listens on. |
| `WORKERS` | `0` | How many workers answer the requests. `0`, or not set: one process does everything. A number: a primary process starts that many workers and runs the eleven timers itself. |
| `PGHOST` | `127.0.0.1` | The host of PostgreSQL. |
| `PGPORT` | `5432` | The port of PostgreSQL. |
| `PGDATABASE` | none: required | The name of the database. |
| `PGUSER` | none: required | The role that the server connects as. |
| `PGPASSWORD` | none: required | That role's password. |
| `WEB_ORIGIN` | `http://localhost:4200` | The wallet's addresses, with commas between: who may call from a browser, and where a passkey may be used. The analytics page has `ANALYTICS_ORIGIN`. |
| `RECOVERY_POD_URL_BASE` | `http://localhost:3100` | This server's address as the keyholders reach it; the banker packet's address is built from it. |
| `RP_ID` | `localhost` | The name that the passkeys of a personal anoPod are tied to. |
| `BUSINESS_RP_ID` | the value of `RP_ID` | The name that the passkeys of a business pod are tied to, such as `business.wallet.anocloud.com`. |
| `ANALYTICS_ORIGIN` | none: no analytics page | The analytics page's origin: `/unlock` alone takes a passkey used there. Never one of `WEB_ORIGIN`. Set with the next row, or neither. |
| `ANALYTICS_ANOPODS` | none | The ids of the pods that the analytics page is for, 64 hex characters each, with commas between: they alone log in at that page and are answered its numbers. |
| `EPHEMERAL_KEY_HOURS` | `12` | How long a session's keys are taken. |
| `CHALLENGE_SECONDS` | `120` | How long a challenge may be used. |
| `ADD_PASSKEY_CHALLENGE_SECONDS` | `600` | How long a challenge for adding a passkey may be used. |
| `TIMESTAMP_WINDOW_SECONDS` | `120` | How far the time of a signed request may be from the server's clock, each way. |
| `MAX_IMAGE_BYTES` | `10485760` | The largest image, decoded. |
| `MAX_PHOTO_BYTES` | `20971520` | The largest photo that travels as bytes in a form upload. The redraw server's setting of this name has the same number. |
| `MAX_IMAGES_PER_REQUEST` | `5` | How many images one request to a security bucket may carry. |
| `VALIDATOR_URLS` | `http://localhost:3001` to `3005` | The validators that this server asks, with commas between; three or more. |
| `DAO_PROPOSE_MIN_VOTES` | `1` | The least DAO votes that a pod needs in the snapshot to post a proposal. |
| `DAO_PROPOSAL_PERCENT` | `15` | The percent of all DAO votes that a pending proposal needs in support to go to a vote. |
| `DAO_PASS_PERCENT` | `50` | The percent of the votes cast that the votes for must be above; at most 99, so a tie fails. |
| `DAO_PENDING_MINUTES` | `10080` | How long a proposal may collect support: a week. |
| `DAO_VOTE_MINUTES` | `20160` | How long an open proposal takes votes: two weeks. |
| `RESEND_API_KEY` | none: no email is sent | The email company's key for the security alerts; set together with `ALERT_EMAIL_FROM` or not at all. |
| `ALERT_EMAIL_FROM` | none | The sender of every alert email, such as `anoPod wallet <alerts@wallet.anocloud.com>`. |
| `ALERT_PUSH_PRIVATE_KEY` | none: no notification is sent | The private half of this server's key for the phones' delivery services; set together with `ALERT_PUSH_CONTACT` or not at all. |
| `ALERT_PUSH_CONTACT` | none | The contact that the delivery services are given, such as `https://wallet.anocloud.com`. |
| `ALERT_REMOVE_MINUTES` | `43200` | How long an email or a phone that was taken off still gets every alert: a month. |
| `VALIDATOR_KEYS_FILE` | `network/validators.json` | The file with the validators' public keys, for their reports of waiting transfers. |
| `ANTHROPIC_API_KEY` | none | Anthropic's key. Without it Joy is off while `JOY_PROVIDER` is `anthropic`, a search by a sentence is taken as typed, and no tool's button asks the small model. |
| `ANTHROPIC_SEARCH_PRICE` | `0.01` | What Anthropic charges for one web search, in US dollars. |
| `JOY_MODEL` | `claude-haiku-5-5` | Anthropic's model that writes Joy's answers. |
| `JOY_EFFORT` | `medium` | How hard Anthropic's model thinks before it answers: `low`, `medium` or `high`. |
| `JOY_MAX_TOKENS` | `16000` | The most tokens that one request to Anthropic may write, the model's thinking among them. |
| `JOY_PRICES` | `0.1,0.5,0.01,0.125` | Anthropic's prices for a million tokens of `JOY_MODEL`, in US dollars: in, out, read from its cache, written to it. A request's cost is worked out with them. |
| `JOY_MAX_SEARCHES` | `3` | The most web searches for one message to Joy; `0` switches web search off. |
| `OPENAI_API_KEY` | none | OpenAI's key: without it Joy makes no picture and is off while `JOY_PROVIDER` is `openai`, no tool's button asks the large model, and the tool maker and the news are off. |
| `OPENAI_SEARCH_PRICE` | `0.01` | What OpenAI charges for one web search, in US dollars. |
| `JOY_PICTURE_MODEL` | `gpt-image-2.6-flare` | OpenAI's model that makes Joy's pictures. |
| `JOY_PICTURE_QUALITY` | `low` | The quality of a picture that Joy has made: `low`, `medium` or `high`. |
| `JOY_PICTURE_SIZE` | `1024x1024` | The width and the height of such a picture, in pixels. |
| `JOY_PICTURE_FORMAT` | `jpeg` | The file format of such a picture: `jpeg`, `png` or `webp`. |
| `JOY_PICTURE_PRICE` | `0.025` | What one picture that Joy has made costs, in US dollars: OpenAI's price for a picture of `JOY_PICTURE_MODEL` in that size and quality. |
| `JOY_PROVIDER` | `anthropic` | The company whose model writes Joy's answers: `anthropic` or `openai`. |
| `JOY_OPENAI_MODEL` | `gpt-6.2-sol` | OpenAI's model that writes Joy's answers while `JOY_PROVIDER` is `openai`. |
| `JOY_OPENAI_EFFORT` | `medium` | How hard that model thinks before it answers: `low`, `medium` or `high`. |
| `JOY_OPENAI_MAX_TOKENS` | `16000` | The most tokens that one request to OpenAI for an answer may write, the model's thinking among them. |
| `JOY_OPENAI_PRICES` | `2,10,0.1,2.5` | The four prices of `JOY_OPENAI_MODEL` at OpenAI, as `JOY_PRICES` has them. |
| `PICTURE_REDRAW_URL` | none: the image scanner is off | Where the redraw server is called; set together with `PICTURE_CHECK_URL` or not at all. Keepers need the scanner on. |
| `PICTURE_CHECK_URL` | none: the image scanner is off | Where the AI server is called, which judges a redrawn picture, works on keepers, and checks a layout and builds a Word file for the anoTools. |
| `KEEPERS_PER_UPLOAD` | `4` | How many photos one upload of keepers takes; the wallet holds it. |
| `KEEPERS_PER_DAY` | `40` | How many keepers one pod saves in any 24 hours. |
| `KEEPERS_R2_ENDPOINT` | none: keepers are off | Cloudflare's address for the keepers' bucket, `https://` and a host; the seven settings of the two buckets are set together or not at all. |
| `KEEPERS_R2_BUCKET` | none | The name of the keepers' bucket at Cloudflare. |
| `KEEPERS_R2_ACCESS_KEY_ID` | none | The id of this server's key for that bucket, which reads and writes its files. |
| `KEEPERS_R2_SECRET_ACCESS_KEY` | none | That key's secret. |
| `KEEPERS_GOOGLE_BUCKET` | none | The name of the keepers' bucket at Google, which holds a second copy of every file. |
| `KEEPERS_GOOGLE_ACCESS_ID` | none | The id of this server's key for that bucket, which can only add a file. |
| `KEEPERS_GOOGLE_SECRET` | none | That key's secret. |
| `VIDEO_CONVERT_URL` | none: videos are off | Where the converting server is called, `http://` or `https://`, a host and maybe a port; video keepers also need keepers on. |
| `VIDEO_KEEPERS_PER_DAY` | `3` | How many video keepers one pod saves in any 24 hours. |
| `VIDEO_OTHERS_PER_DAY` | `10` | How many videos one pod sends into posts and chats in any 24 hours, beside its video keepers. |
| `VIDEO_MAX_FILE_BYTES` | `2147483648` | The most bytes of a phone's file that an upload takes, 8589934592 at the most; the converting server's own `MAX_FILE_BYTES` has to be at least this. |
| `VIDEO_PART_BYTES` | `4194304` | How many bytes of the phone's file one part of an upload holds, 8388608 at the most; the wallet is handed it. |
| `VIDEO_MAX_SECONDS` | `300` | The longest video in seconds, which the wallet is handed; the converting server's own `MAX_SECONDS` is what refuses a longer one. |
| `ANOCUT_URL` | none: anoCut is off | Where the editing server is called, `http://` or `https://`, a host and maybe a port. An edit's videos keep to `VIDEO_MAX_FILE_BYTES` and `VIDEO_PART_BYTES`. |
| `GEMINI_API_KEY` | none: an edit takes no sentence | Google's key for the model that reads the one sentence of an edit of anoCut. |
| `ANOCUT_MODEL` | `gemini-3.5-flash-lite` | Google's model that reads a sentence of anoCut. |
| `ANOCUT_PRICES` | `0.15,1.25,0.30,2.50` | Google's prices for a million tokens of `ANOCUT_MODEL`, in US dollars: in and out on the Flex tier, then in and out on the standard tier. |
| `ANOCUT_FLEX_MINUTES` | `10` | For how many minutes a sentence is asked again on Google's Flex tier while Google has no room there, before it is asked once on the standard tier; 1440 at the most. |
| `ANOSHARE_PEOPLE_PER_CIRCLE` | `5000` | How many people one anoCircle has at the most, the invitations that are not answered yet counted with them. |
| `ANOSHARE_CIRCLES` | `20` | How many anoCircles one pod has at the most. |
| `ANOTOOLS_MEGABYTES_PER_TOOL` | `100` | How many megabytes of entries one anoTool holds at the most, each entry counted as its encrypted text and 600 bytes for its row. |
| `ANOTOOLS_DOCUMENTS_PER_TOOL` | `1000` | How many documents one anoTool holds at the most. |
| `ANOTOOLS_PEOPLE_PER_TOOL` | `50` | How many people one anoCloudTool has at the most, its owner and the open invitations counted with them. |
| `ANOTOOLS_PHOTOS_PER_DAY` | `100` | How many photos one pod saves into its anoTools in any 24 hours. |
| `ANOTOOLS_R2_ENDPOINT` | none: a tool's photos are off | Cloudflare's address for the bucket of the tools' photos, `https://` and a host; its seven settings are set together or not at all. |
| `ANOTOOLS_R2_BUCKET` | none | The name of the bucket of the tools' photos at Cloudflare. |
| `ANOTOOLS_R2_ACCESS_KEY_ID` | none | The id of this server's key for that bucket, which reads, writes and deletes its files. |
| `ANOTOOLS_R2_SECRET_ACCESS_KEY` | none | That key's secret. |
| `ANOTOOLS_GOOGLE_BUCKET` | none | The name of the bucket of the tools' photos at Google, which holds a second copy of every file. |
| `ANOTOOLS_GOOGLE_ACCESS_ID` | none | The id of this server's key for that bucket, which can add a file and delete one. |
| `ANOTOOLS_GOOGLE_SECRET` | none | That key's secret. |
| `ANOTOOLS_SMALL_PRICES` | `0.1,0.5,0.01,0.125` | The four prices of the small model that a tool's button asks, Claude Haiku 5.5 at Anthropic, as `JOY_PRICES` has them. |
| `ANOTOOLS_LARGE_MODEL` | `gpt-6.2-sol` | OpenAI's model that a tool's button asks as the large model; its default is the default of `JOY_OPENAI_MODEL`. |
| `ANOTOOLS_LARGE_PRICES` | `2,10,0.1,2.5` | The four prices of `ANOTOOLS_LARGE_MODEL`, as `JOY_PRICES` has them. |
| `ANOTOOLS_MAKER_MODEL` | `gpt-6.3-astra` | OpenAI's model with which Joy makes and changes anoTools in the tool maker, under any `JOY_PROVIDER`. |
| `ANOTOOLS_MAKER_EFFORT` | `high` | How hard that model thinks before it answers in the tool maker: `low`, `medium` or `high`. |
| `ANOTOOLS_MAKER_PRICES` | `8,40,0.4,10` | The four prices of `ANOTOOLS_MAKER_MODEL`, as `JOY_PRICES` has them. |
| `ANOTOOLS_TOOLS_PER_DAY` | `4` | How many anoTools one pod keeps in any 24 hours: a tool that Joy made in the tool maker counts when its member keeps it. |
| `ANOTOOLS_TOOLS_PER_POD` | `200` | How many kept anoTools one pod has at the most, those that it added from the anoStore among them. |
| `ANOSTORE_MINUTES_OPEN` | `60` | For how many minutes after its last use the records of an added tool stay rows that are not encrypted; then the timer of the anoStore makes them a blob. |
| `ANOSTORE_BLOBS_KEPT` | `10` | How many blobs of one added tool are kept; the oldest goes when a new one is written. |
| `ANOSTORE_MEGABYTES_PER_PERSON` | `10` | How many megabytes the data store of an added tool holds at the most for each person in the tool. |
| `HELP_CHAT_KEEP_DAYS` | `30` | For how many days of 24 hours an ended help chat can still be read; then the timer of the help chats deletes it. A whole number from 1 to 89,478,485. |
| `CHAT_PHOTOS_PER_DAY` | `50` | How many photos one pod sends into chats in any 24 hours; a photo that its sender has deleted is not counted. |
| `LIVEKIT_URL` | none: video calls are off | The media server's address, `ws://` or `wss://` and a host. With one or two of its three settings set, or another form, this server does not start. |
| `LIVEKIT_API_KEY` | none | The name of the key with which this server signs its requests to the media server and every access token. |
| `LIVEKIT_API_SECRET` | none | That key's secret. |
| `CALL_MAX_PEOPLE` | `50` | How many people one video call takes. |
| `LIVE_MAX_VIEWERS` | `500` | How many viewers one live stream of a site takes. It is the live streams' one setting: they are on while the calls are, with the calls' three. |
| `NEWS_SECRET_SHA256` | none: no edition of the news is made | The SHA-256, as 64 hex characters, of the secret that the news program sends; that program's machine makes both. |
| `NEWS_MODEL` | `gpt-6.3-astra` | OpenAI's model that puts an edition of the news together. |
| `NEWS_EFFORT` | `high` | How hard that model thinks before it answers: `low`, `medium` or `high`. |
| `NEWS_PICTURE_MODEL` | `gpt-image-2.6-flare` | OpenAI's model that draws the pictures of an edition of the news. |
| `NEWS_PICTURE_SIZE` | `1536x1024` | The width and the height of such a picture, in pixels. |
| `NEWS_PICTURE_QUALITY` | `low` | The quality of such a picture: `low`, `medium` or `high`. |
| `TOOLS_LIMIT_USD_PER_DAY` | `10` | The tools limit: how many US dollars a pod gets added on each day (UTC) for its messages in the tool maker, counted as what OpenAI charges for them. |
| `TOOLS_LIMIT_USD_MOST` | `40` | How many US dollars the tools limit holds at the most: what a pod does not use on one day stays for the next, up to this. A pod starts with it. |
| `TOTAL_LIMIT_USD_PER_DAY` | `20` | The total limit: the US dollars a pod gets added each day (UTC) for what AI models do for it: the tool maker, Joy's chat, tools' questions, a sentence of anoCut. |
| `TOTAL_LIMIT_USD_MOST` | `80` | How many US dollars the total limit holds at the most. A pod starts with it. |

## Genesis and appointments

Nothing can be vouched until a seed exists. The first super seeds are made by the operator: create the pod through the wallet like any other, then

```bash
npm run make-super-seed -- <anopod id, hex>
```

sets `vouched = true` and inserts the `super_seeds` row with `vouched_by = 'genesis'`, in one transaction. It can be run again and then changes nothing; there is no route for it. A pod that a super seed vouches for is vouched at once and becomes a seed; a pod that two seeds vouch for is vouched but not a seed. A business pod asks no seed: two moderators approve it, and the second approval sets its `vouched`.

Moderators and attestors are appointed the same way: create the pod through the wallet, then

```bash
npm run appoint -- <anopod id, hex> <moderator|attestor|validator|masterPod>
npm run revoke -- <anopod id, hex>
```

inserts the `appointments` row with `appointed_by = 'operator'`, or ends the pod's live appointment. `validator` and `masterPod` open no route: they only let the pod stake for that purpose at the validators. A pod holds one role at a time: revoke, then appoint again for another. Running `appoint` again for the same role changes nothing and says so. There is no route for either.

## Where things are

```
src/
  server.js        starts the server, its workers when the setting WORKERS names a number, and its eleven timers, and shuts down cleanly
  app.js           builds the Express app, sets the largest body and mounts the routers
  config/          the settings, read and checked once at the start
  db/              the shared connection pool, and the helper for a transaction
  crypto/          bytes, canonical JSON, hashes and the two signatures; this server's two encryptions: hybrid.js, to a personal site's key, and anopod-key.js, to a pod's own key; video-pieces.js, the pieces of a video under a key of its own; store-blob.js, the pieces of a blob of the anoStore under a key of its own
  util/            ids, the checks of an image, and the shape of an answer and of a refusal
  middleware/      the answer to an unknown path, and the handler of an error
  health/          the health check
  auth/            the challenge, the session's signed envelope, the levels, the check of a passkey, and the form upload that carries a photo
  anopods/         a pod: made, unlocked, its status, its profile and its setup, and the search of the pods by a part of a name or of a username
  passkeys/        more than one passkey on a pod, and the signing servers' check of a passkey
  vouching/        finding a pod by its username, asking a seed to vouch, and the seed's answers
  business/        the business pods: a business's facts, its request to the moderators and their answers
  license/         the business license: the validators' question, what a pod's payments bought, the record of prices
  sites/           the sites of businesses and of persons: lines, posts, pictures, follows, reports, likes and comments
  site-payments/   paying on a business site: the pay buttons, a payment's row, the ask of three validators, the payment clock
  anobox/          the anoBox: the posts of the sites that a pod follows, its folders, its mark of what it has seen
  notifications/   the two routes of the notifications, and the write of a notification for every other folder
  security/        the two security buckets
  chat/            rooms, invites, join requests, messages, a chat's photos, a room's picture, and which trade belongs to which marketplace chat
  help/            the help requests: a member asks the moderators for help; their list, the start, the join and the end of a help chat, and the timer that deletes an ended one
  calls/           video calls in chats: the start and the join of a call, what the person who started a call can do in it, the requests to the media server, the access tokens, and the timer that writes a call's end
  live/            live streams of the sites: going live in two requests, watching, the ends, and what the calls' timer does for a running live stream
  events/          events and their event rooms: an event made, changed and cancelled, the list, the room's key for a pod that comes, and the rows that tell the people of a room that the event has begun
  pictures/        the image scanner: the call to the redraw server and the call to the AI server; and the checks of a photo's file
  stickers/        the stickers: the list, a picture, and the rules of a set's name and of a sticker's number
  marketplace/     the listings
  anoscore/        the anoScore: the points that a pod earns, the question to three validators about a released trade, and the timer that adds the points up into each pod's level
  anos-accounts/   the anos accounts that a pod made, and the validators' read of one
  wallet-memory/   what a wallet remembers for its pod: its notes on transactions and its settings
  joy/             Joy, the wallet's AI: her routes, the calls to Anthropic and to OpenAI, her memory, her pictures and her files
  keepers/         keepers, the photos that a pod keeps: saving, the list, the search, and the calls to the two servers, Anthropic and the two buckets; a video keeper is listed and found here too
  videos/          videos, the videos that a pod keeps, the videos in the posts of sites and the videos in chats: the upload in parts, the calls to the converting server, the play, the delete of a chat's video, and the timer that saves a converted video as a keeper, writes it with its post or saves it for its chat
  anocut/          anoCut, the wallet's video editor: an edit's row, the videos passed on in parts, the calls to the editing server, the play of the finished video, the delete, and the timer that carries a started edit to its end and has Google's model read an edit's sentence
  anotools/        anoTools, the small apps of a member's own: the list, one tool, a press of a button, the ten anoSkills, the readable copy of a tool in use, from which PostgreSQL makes its lists, the questions to the two models, a tool's photos in their two buckets, the search by a sentence, documents and their layouts, a tool's own pictures, typed words, the delete of a tool, the timer, the tool maker: a message to Joy, where a pod's last message stands, the check of a tool, and the draft; and the anoCloudTools, which several members use together: who is in one, the invitations, and what each person is let see and do
  anostore/        the anoStore: the tools that approved makers made and their files, the adding of one, an added tool's data store with its records, its blobs and a restore, and the timer that closes a data store
  recovery/        the recovery of a locked-out person: the case, its recovery pod, the moderators' part, the shares and the finish
  attesting/       the attestors' cases on assisted trades and on disputed escrows, and the person's part in them
  break-glass/     the break-glass moves of a recovery, and the attestors' sign-offs on them
  dao/             DAO voting: proposals, supports and votes, the read of the stakes from a validator, the DAO clock
  alerts/          the security alerts: a pod's emails and phones, the validators' reports, the words of an alert, and the alert sender, which also sends the phones' notifications of the events
  analytics/       the analytics: the active daily users, counted with a list in each process's memory, the request for their numbers, and the timer that deletes the rows of older days
  cost-limits/     the two limits by cost: what a request to a company's AI model costs at the prices of the settings, the look at a pod's row before a request, and the cost taken off after it
  news/            the news: a country's items from the news program, the edition that OpenAI's model puts together from them, its pictures, and the reads of a paper and of a picture
  appointments/    who holds a live appointment; the two scripts alone write it
db/
  schema.sql       the whole schema, built from nothing
joy/
  shared-memory.md what every request for an answer of Joy's begins with, the same for every member
network/
  validators.json  the id and the public key of each validator: who may report a waiting transfer
scripts/           the operator's scripts, one for each `npm run` line above; find-psql.sh finds psql for the two database scripts
docs/              old papers, frozen: see the last part
```

Each feature folder has its router (the paths and their levels), its handlers (HTTP in and out only), its service (the checks, in order, which answer `ok(status, body)` or `refuse(status, reason)`) and its queries (the SQL). Every write of more than one row is one transaction through `src/db/transaction.js`.

Eleven timers run in the process, each once at the start. Six then run every minute: the DAO clock (`src/dao/dao-clock.js`), the alert sender (`src/alerts/alert-sender.js`), the payment clock (`src/site-payments/payment-clock.js`), the timer of the anoTools (`src/anotools/anotools.timer.js`), the timer of the anoStore (`src/anostore/anostore.timer.js`) and the timer of the help chats (`src/help/help.timer.js`). The seventh, the timer of the calls (`src/calls/calls.timer.js`), runs every 15 seconds, and only while the three settings of the media server are set; the same run looks after the live streams of the sites (`src/live/live.timer.js`). The eighth, the timer of the videos (`src/videos/videos.timer.js`), runs every 10 seconds, and only while videos are on. The ninth, the timer of the anoScore (`src/anoscore/anoscore.timer.js`), and the tenth, the timer of the analytics (`src/analytics/analytics.timer.js`), run every hour. The eleventh, the timer of anoCut (`src/anocut/anocut.timer.js`), runs every 10 seconds, and only while anoCut is on. With the setting `WORKERS` they run in the primary process alone; a worker runs none of them, and still sends at once a security alert that a request of its own raised. Three files call the validators: `src/dao/validators.client.js` for the DAO stakes, `src/license/fund-payments.client.js` for what an account paid into the fund, and `src/site-payments/confirm.client.js` for whether a transfer is written, which the payments on a site and the anoScore ask.

## Not built, by decision

A change that builds one of these takes its line out.

- Inside recovery: one approval and one rejection on a case; the meeting link by email; limits on opening cases; notifications for case events.
- Inside attestation: an attestor's history of cases; a party deleting or replacing their evidence, other content types or larger files; a time limit on open cases, a case on a trade whose accounts the masterpod does not know; the meeting link by email; notifications for bucket views and key shares; paging on the lists.
- Inside break-glass moves: notifications to the attestors when moves are filed, and to the person when the case is decided or dismissed; a move filed after a cancel on the ledger; a dismissal with an effect on the ledger; the owner's dispute path, forwarding and a repeat sweep for money that lands in an old account after the move.
- Several live sessions per pod.
- Purging pods that never got vouched, and their usernames.
- Removing a member from a room, but for a revoked moderator, whom `npm run revoke` takes out of the help chats; rotating a room key.
- Editing a listing, a profile or a selfie.
- Push delivery of notifications and messages: the phone polls. Only the security alerts also go to the phone and by email, and the begin of an event that a pod is coming to goes to its phones.
- Generic encrypted object storage, anoSphere, the anos interface.
- Anti-abuse limits on `/challenge` and `/create-anopod`.
- Removing one passkey; a cap on a pod's passkeys; a name or a date for the main passkey.
- A route that hands out an account's blob with both pairs, for the screen where a person asks for their second key; signing servers that keep their own list of passkeys; a limit on how often `/check-signing-passkey` may be asked; the masterpod's own passkey check at a moderator's sign-off.

## Old papers

`docs/schemas.md` was the specification until December 2026, and `docs/build-plan.md` tells how the first build went. Both are frozen: nothing is added to them, and where they and the code differ, the code is right.
