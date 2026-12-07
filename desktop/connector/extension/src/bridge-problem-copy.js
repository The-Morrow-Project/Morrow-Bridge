/**
 * What a person reads when Morrow Bridge cannot finish a step.
 *
 * Every failure the Morrow Bridge pages receive carries a stable code: connector/extension/src/
 * service-worker.js answers `{ ok: false, code, error }` for both its settings requests and its
 * popup and setup-guide requests. Each code answers the same three questions here: what happened,
 * why, and what to do next. Nothing in this file reads storage, Chrome or the network, so a page
 * can render a state without another round trip.
 *
 * The first group is the codes the pages receive from the extension itself. The second group is the
 * codes Morrow Bridge returns for one course read or change; they reach a person through the
 * assistant today, and a page that is handed one renders the same words rather than a generic
 * sentence. A code no version of this file knows still reaches the page with its own state name in
 * it, so a support conversation starts from the word the person can see.
 */

/**
 * The one recovery for Morrow and Morrow Bridge versions that do not match, shown by the popup, the
 * setup guide and this copy alike. After a Morrow update Chrome still runs the old Morrow Bridge
 * until it is reloaded; when the Bridge folder itself is out of date, the Morrow app shows its own
 * Morrow Bridge step.
 */
export const VERSION_MISMATCH_RECOVERY = "Select Reload Morrow Bridge in the Morrow Bridge popup. If the versions still do not match, open the Morrow app and select Update Bridge.";

const COPY = {
  course_access_account_required: {
    title: "This action needs Account access",
    detail: "This action applies to the learning account and cannot be limited to selected courses. Morrow sent nothing.",
    action: "Choose Account access in the Morrow Bridge popup to use it.",
  },
  course_access_account_scope: {
    title: "Account access covers this course",
    detail: "Disconnecting one course would conflict with the account access you chose.",
    action: "Choose Selected courses in the Morrow Bridge popup to limit access to specific courses.",
  },
  course_access_mode_invalid: {
    title: "Choose a course access mode",
    detail: "Morrow accepts Selected courses or Account access.",
    action: "Choose one of those modes in the Morrow Bridge popup.",
  },
  course_access_sender_refused: {
    title: "Use Morrow Bridge's access controls",
    detail: "This request did not come from Morrow Bridge's own setup controls.",
    action: "Open the Morrow Bridge popup and choose Course access there.",
  },
  // --- Connecting Morrow, Chrome and a learning platform ---------------------------------------------
  bridge_not_connected: {
    title: "Morrow is not running on this computer",
    detail: "Morrow Bridge asked the Morrow app on this computer to start a connection, and nothing answered.",
    action: "Open the Morrow app, then select Connect the Morrow app again.",
  },
  bridge_pairing_refused: {
    title: "Morrow answered but did not start a connection",
    detail: "The Morrow app on this computer answered Morrow Bridge, and it did not start a new connection.",
    action: "Quit and reopen the Morrow app, then select Connect the Morrow app again.",
  },
  bridge_pairing_folder_unconfirmed: {
    title: "Morrow could not confirm this copy of Morrow Bridge",
    detail: "Morrow connects only the Morrow Bridge that Chrome loaded from the folder Morrow set up on this computer, and this copy did not prove it came from that folder.",
    action: "In the Morrow app, select Show Bridge folder. Load that folder with Load unpacked on the Chrome extensions page, then select Connect the Morrow app again.",
  },
  bridge_pairing_sender_refused: {
    title: "The connection was not started from Morrow Bridge",
    detail: "Morrow Bridge starts a connection only when you select Connect the Morrow app in its popup or its setup guide.",
    action: "Open the Morrow Bridge popup and select Connect the Morrow app.",
  },
  bridge_consent_sender_refused: {
    title: "Consent was not withdrawn from Courses & access",
    detail: "Morrow Bridge withdraws course data consent only when you select Withdraw consent in its Courses & access.",
    action: "Open Courses & access and select Withdraw consent.",
  },
  bridge_reconnect_sender_refused: {
    title: "Connection check was not started from Morrow Bridge",
    detail: "Only the Morrow Bridge popup can retry its saved connection to Morrow.",
    action: "Open the Morrow Bridge popup and select Check connection.",
  },
  bridge_takeover_sender_refused: {
    title: "Moving Morrow to this profile was not started from Morrow Bridge",
    detail: "Morrow moves its connection to this Chrome profile only when you select Use Morrow in this profile in the Morrow Bridge popup or its setup guide.",
    action: "Open the Morrow Bridge popup and select Use Morrow in this profile.",
  },
  bridge_not_paired: {
    title: "Morrow Bridge is not connected to Morrow in this profile yet",
    detail: "This Chrome profile has no saved connection to Morrow, so there is no connection to move here.",
    action: "Connect this profile first: select Connect the Morrow app in the Morrow Bridge popup, then choose Use Morrow in this profile if Morrow is still in another profile.",
  },
  bridge_pairing_response_timeout: {
    title: "Morrow did not answer in time",
    detail: "Morrow Bridge reached the Morrow app on this computer, and the app did not finish answering in time, so nothing was connected.",
    action: "Check that the Morrow app is open and responding, then select Connect the Morrow app again.",
  },
  bridge_pairing_response_interrupted: {
    title: "Connecting the Morrow app stopped before it finished",
    detail: "Morrow Bridge was disconnected, or course data use was no longer accepted, while it waited for the Morrow app, so nothing was connected.",
    action: "Select Connect the Morrow app again when you want Morrow Bridge to connect.",
  },
  bridge_pairing_response_invalid: {
    title: "Morrow Bridge could not read the Morrow app's answer",
    detail: "The answer from the Morrow app's address on this computer is not in the form this Morrow Bridge uses, so nothing was connected. The Morrow app may be a different version, or another program may be answering at that address.",
    action: "Quit and reopen the Morrow app, then select Connect the Morrow app again. If this continues, follow the Morrow Bridge step in the Morrow app.",
  },
  bridge_pairing_response_too_large: {
    title: "The Morrow app's answer was too large to come from Morrow",
    detail: "The answer from the Morrow app's address on this computer was far larger than Morrow's answer, so Morrow Bridge stopped reading it and connected nothing. Another program may be answering at that address.",
    action: "Restart your computer, open the Morrow app, then select Connect the Morrow app again.",
  },
  bridge_pairing_superseded: {
    title: "A newer connection request replaced this one",
    detail: "Connect the Morrow app was selected again, or Morrow Bridge was disconnected, while this one waited for the Morrow app. Morrow Bridge keeps only the newest request, so this one connected nothing.",
    action: "Open the Morrow Bridge popup to see whether Morrow is connected. If it is not, select Connect the Morrow app once.",
  },
  bridge_version_mismatch: {
    title: "Morrow and Morrow Bridge versions do not match",
    detail: "The Morrow app on this computer refused the connection because it expects a different Morrow Bridge.",
    action: VERSION_MISMATCH_RECOVERY,
  },
  bridge_port_in_use: {
    title: "Another Morrow is already using this connection",
    detail: "Chrome works with one Morrow at a time, and a second Morrow cannot take the connection from the first.",
    action: "Close the other Morrow, or use one Morrow for all your assistants.",
  },
  bridge_extension_unreachable: {
    title: "Morrow Bridge is not answering in Chrome",
    detail: "Chrome could not reach Morrow Bridge, so this page has no current state to show.",
    action: "Open the Chrome extensions page, turn Morrow Bridge on, then open this page again.",
  },
  bridge_extension_reloaded: {
    title: "Morrow Bridge was reloaded while this page was open",
    detail: "Morrow Bridge was reloaded or updated under this tab, so this page is out of date.",
    action: "Reload this page to read the current state.",
  },
  connector_catalog_invalid: {
    title: "Morrow Bridge cannot read its own list of course actions",
    detail: "This Chrome extension is damaged or only partly updated, so it cannot say which course actions it supports.",
    action: "Reload Morrow Bridge on the Chrome extensions page, then open this page again.",
  },
  connector_private_contract_invalid: {
    title: "Morrow Bridge files come from different versions",
    detail: "Part of this Chrome extension does not match the rest, so Morrow Bridge cannot connect or run course actions.",
    action: "Open the Morrow app and follow its Morrow Bridge step, then reload Morrow Bridge on the Chrome extensions page.",
  },
  bridge_request_failed: {
    title: "Morrow could not complete that step",
    detail: "Morrow Bridge reported no reason for this one.",
    action: "Try again. If it continues, check that the Morrow app is running on this computer.",
  },
  course_data_consent_required: {
    title: "Course data use is not accepted",
    detail: "Morrow Bridge does not connect to Morrow or read course data until you accept the course data disclosure.",
    action: "Open the Morrow Bridge popup or setup guide, read the disclosure, then select Agree and continue if you accept it.",
  },
  course_tab_missing: {
    title: "No signed-in course tab is open here",
    detail: "Morrow connects the signed-in Canvas or Moodle course that is open in front of you, and this Chrome window has none.",
    action: "Open the signed-in Canvas or Moodle course that Morrow should use. The Morrow Bridge popup then shows Connect Canvas or Connect Moodle.",
  },
  course_site_access_required: {
    title: "Chrome has not given Morrow access to this Canvas or Moodle address",
    detail: "Morrow reads and changes only the Canvas or Moodle addresses you allow in Chrome, and this one is not allowed yet.",
    action: "Select Connect Canvas or Connect Moodle in the Morrow Bridge popup, then choose Allow in Chrome.",
  },
  course_sign_in_required: {
    title: "This tab is not a signed-in course",
    detail: "Morrow could not find a signed-in Canvas or Moodle course in this tab.",
    action: "Open a Canvas or Moodle course and sign in. The Morrow Bridge popup then shows Connect Canvas or Connect Moodle.",
  },
  course_permission_denied: {
    title: "Chrome did not give Morrow access to this Canvas or Moodle address",
    detail: "The Chrome access request was answered with no, so nothing is connected.",
    action: "Select Connect Canvas or Connect Moodle again, then choose Allow in Chrome.",
  },
  course_permission_prompt_missing: {
    title: "Chrome did not show its access request",
    detail: "Chrome never displayed the access request, so Morrow received no answer.",
    action: "Close this popup and open it again on the signed-in course. Then select Connect Canvas or Connect Moodle.",
  },
  course_connection_superseded: {
    title: "Another course connection replaced this one",
    detail: "Connect Canvas or Connect Moodle started again, or Morrow was disconnected, before this course finished connecting, so Morrow did not connect it.",
    action: "Open the course you want in Chrome, then select Connect Canvas or Connect Moodle in the Morrow Bridge popup once.",
  },
  blackboard_browser_unsupported: {
    title: "Morrow does not connect Blackboard through Chrome",
    detail: "Blackboard Learn uses the REST connection in the Morrow app. No live Blackboard site has been tested.",
    action: "Connect Blackboard in the Morrow app, and use Chrome for your Canvas and Moodle courses.",
  },
  platform_open_anchor_missing: {
    title: "Morrow has no saved site for this course",
    detail: "The saved connection for this course is gone.",
    action: "Connect the course again from the Morrow Bridge popup.",
  },

  // --- Choosing courses and Edit access in Plan and Edit settings -------------------------------
  edit_policy_failed: {
    title: "Morrow could not complete this permission action",
    detail: "Morrow Bridge reported no reason for this one.",
    action: "Refresh this page, then try the change again.",
  },
  edit_policy_status_unreadable: {
    title: "Morrow Bridge answered with a course state this page cannot read",
    detail: "The list of connected courses and their Edit access did not arrive in the shape this page expects.",
    action: "Refresh this page. If it continues, reload Morrow Bridge on the Chrome extensions page.",
  },
  edit_policy_options_unreadable: {
    title: "Morrow Bridge answered with an action list this page cannot read",
    detail: "The individual actions for this course did not arrive in the shape this page expects, so none are shown.",
    action: "Refresh this page, then open the course again. If it continues, reload Morrow Bridge on the Chrome extensions page.",
  },
  edit_policy_save_unconfirmed: {
    title: "Morrow did not confirm Edit access for one selected course",
    detail: "Morrow Bridge answered without the saved Edit access, so this page cannot say that course has it.",
    action: "Refresh this page to see which courses have Edit access now, then save the rest again.",
  },
  edit_policy_revoke_unconfirmed: {
    title: "Morrow did not confirm that Edit access was removed",
    detail: "Morrow Bridge answered without confirming the removal for one selected course.",
    action: "Refresh this page to see which courses are back in Ask first, then return the rest again.",
  },
  edit_policy_binding_missing: {
    title: "This course is no longer connected",
    detail: "The course this action names is not one of the courses connected in this Chrome session.",
    action: "Refresh this page. If the course is still missing, open it in Canvas or Moodle and select Connect Canvas or Connect Moodle in the Morrow Bridge popup.",
  },
  edit_policy_binding_stale: {
    title: "This course connection needs a signed-in tab again",
    detail: "Edit access is saved only for a Canvas or Moodle connection Morrow can reach now, and this one is closed or signed out.",
    action: "Select Open Canvas or Open Moodle for this course, sign in if asked, then try again.",
  },
  edit_policy_revision_stale: {
    title: "This course access changed before Morrow could save it",
    detail: "Someone or something changed this course's access while this page was open.",
    action: "Refresh this page, then review the selected courses again.",
  },
  edit_policy_category_unavailable: {
    title: "One selected change type is not available for every selected course",
    detail: "Morrow can save only a change type that each selected course offers, and at least one of these courses does not offer this one.",
    action: "Clear that change type, or select only the courses that offer it, then try again.",
  },
  edit_policy_categories_invalid: {
    title: "No change type is selected",
    detail: "Edit access names the exact change types Morrow may make, so it cannot be saved empty.",
    action: "Select at least one available change type before saving.",
  },
  edit_policy_expiration_invalid: {
    title: "This saved Edit access has an end time Morrow cannot use",
    detail: "The course kept Edit access from an earlier version of Morrow Bridge, and its saved end time is not valid, so Morrow does not use it.",
    action: "Return the course to Ask first in Courses & access, then choose Edit again.",
  },
  edit_policy_sender_refused: {
    title: "Morrow did not accept this permission request from this page",
    detail: "Morrow saves Edit access only from Courses & access, and reads it or returns a course to Ask first only from there or the Morrow Bridge popup, so nothing changed.",
    action: "Open Courses & access from the Morrow popup, then make the change there.",
  },
  course_discovery_sender_refused: {
    title: "This course search was not started from Courses & access",
    detail: "Morrow accepts a course search only from its own settings page, so nothing was read.",
    action: "Open Courses & access from the Morrow popup, then search there.",
  },
  course_discovery_anchor_missing: {
    title: "No connected learning platform is selected",
    detail: "Morrow lists available courses from a signed-in Canvas or Moodle site, and this site is no longer connected.",
    action: "Open a course on that site, select Connect Canvas or Connect Moodle in the Morrow Bridge popup, then select Refresh connected courses.",
  },
  course_discovery_anchor_stale: {
    title: "This learning platform needs a signed-in tab again",
    detail: "Morrow reads available courses through a signed-in tab from that site, and it is closed or signed out.",
    action: "Open one course from this site in Chrome and sign in, then select Refresh connected courses.",
  },
  course_discovery_failed: {
    title: "Morrow could not read the available courses",
    detail: "Canvas or Moodle did not return a list Morrow could read.",
    action: "Keep one signed-in course tab open, then select Refresh connected courses.",
  },
  course_discovery_more_failed: {
    title: "Morrow could not load more available courses",
    detail: "The courses already listed remain available; only the next page failed.",
    action: "Select Load more available courses to try that page again.",
  },
  course_discovery_receipt_missing: {
    title: "This list of available courses is no longer available",
    detail: "Morrow connects courses only from a list it read in this session, and that list is gone.",
    action: "Select Refresh connected courses, then select Connect on the course again.",
  },
  course_discovery_receipt_stale: {
    title: "This list of available courses has expired",
    detail: "Morrow connects courses only from a current list, so an expired one is not used.",
    action: "Select Connect on the course again. Morrow reads the list again first.",
  },
  course_discovery_complete: {
    title: "Every available course from this platform is already listed",
    detail: "There is no further page to load from this platform.",
    action: "Select Connect on each course you want from the list.",
  },
  course_selection_invalid: {
    title: "That course is not in the current list of available courses",
    detail: "Morrow connects only a course from the list it read, and the list changed after this page showed it, so nothing was connected.",
    action: "Select Refresh connected courses, then select Connect on the course in the new list.",
  },
  course_selection_unavailable: {
    title: "One selected course is no longer available from this site",
    detail: "The course list changed after it was read, so Morrow did not connect the selection.",
    action: "Select Refresh connected courses to read the list again, then connect a course the site still offers.",
  },
  course_selection_target_refused: {
    title: "Morrow could not confirm every selected course",
    detail: "Morrow connects a course only after Canvas or Moodle returns that exact course, and one did not match.",
    action: "Select Refresh connected courses, then select Connect on the course the site returns.",
  },
  course_file_access_change_failed: {
    title: "Morrow could not turn on course file access",
    detail: "Chrome did not complete the file access request, so course file content stays off.",
    action: "Try Enable course file access again, and choose Allow in Chrome.",
  },
  course_file_access_permission_remove_failed: {
    title: "Course file access is off, and Chrome kept its file permission",
    detail: "Morrow will not read course file content, but Chrome still holds the wider site permission it granted.",
    action: "Remove that permission on the Chrome extensions page under Morrow Bridge site access.",
  },

  // --- A Private Chat message Morrow did not send ------------------------------------------------
  private_chat_course_unavailable: {
    title: "The course for this Private Chat is not open",
    detail: "Morrow sent nothing. Morrow reads the course's class list from its signed-in Canvas or Moodle tab, and that tab is closed or signed out.",
    action: "Open the course in Canvas or Moodle and sign in if asked, then send the message again.",
  },
  private_chat_roster_incomplete: {
    title: "Morrow could not read this course's class list",
    detail: "Morrow sent nothing. Morrow protects student names only against the complete class list, and Canvas or Moodle did not return all of it.",
    action: "Keep the course open and signed in, wait a moment, then send the message again.",
  },
  protected_request_identifier_unknown: {
    title: "A student detail matches no student in this course",
    detail: "Morrow sent nothing. A student you listed, or an email address or student ID in the message, is not on this course's class list.",
    action: "Check the spelling of each listed student, and remove any email address or ID that is not a student in this course, then send again.",
  },
  protected_request_identifier_ambiguous: {
    title: "A name in the message matches more than one student",
    detail: "Morrow sent nothing. Morrow cannot tell which student the name means.",
    action: "Use the student's full name or email address in the list and in the message, then send again.",
  },
  protected_request_assertion_missing: {
    title: "A listed student is not named in the message",
    detail: "Morrow sent nothing. Each student in the list must appear in the message, so Morrow knows the list matches what you wrote.",
    action: "Name that student in the message, or remove the student from the list, then send again.",
  },
  protected_request_existing_label_refused: {
    title: "The message uses a student label this chat has not given",
    detail: "Morrow sent nothing. A label such as Student A1 names a student only after Morrow gives that label in this course.",
    action: "Write the student's name instead of the label, then send again.",
  },
  private_chat_exchange_changed: {
    title: "The assistant is no longer waiting for this message",
    detail: "Morrow sent nothing. The assistant's Private Chat ended or started over before this message was protected and sent.",
    action: "Ask your assistant to start Private Chat again, then send your message.",
  },
  private_chat_scope_change_refused: {
    title: "This Private Chat belongs to another course",
    detail: "Morrow sent nothing. One Private Chat works in one course, and this message names a different course.",
    action: "Close this drawer, then ask your assistant to start a new Private Chat for this course.",
  },
  private_chat_message_invalid: {
    title: "Morrow could not read this message",
    detail: "Morrow sent nothing. The message or the student list is longer than Morrow accepts, or the message starts with a bracket, which Morrow reads as a data block, and the block is not complete.",
    action: "Shorten the message or the list, or start the message with a word, then send again.",
  },
  private_chat_labels_unavailable: {
    title: "This question names a student",
    detail: "Morrow did not copy the question. Morrow Bridge does not yet know the label your assistant uses for this student, so a copied label could point to a different student.",
    action: "Ask your assistant to start a Private Chat for this course, then send the question from here.",
  },
  private_chat_send_failed: {
    title: "Morrow could not send this message",
    detail: "Morrow Bridge reported no reason for this one, and the message was not sent.",
    action: "Send the message again. If it fails again, close this drawer and ask your assistant to start a new Private Chat.",
  },

  // --- One course read or change Morrow Bridge could not complete -------------------------------
  canvas_binding_required: {
    title: "The Canvas or Moodle tab is not open and signed in",
    detail: "Morrow sent nothing. The signed-in Canvas or Moodle tab for this course is closed, signed out, or showing another page.",
    action: "Open the course in Canvas or Moodle and sign in, then ask your assistant again. If the course is closed, select Open Canvas or Open Moodle in the Morrow Bridge popup.",
  },
  canvas_session_expired: {
    title: "Canvas signed you out",
    detail: "Morrow sent nothing. Your Canvas sign-in ended, and Canvas asked for your school sign-in before it would answer.",
    action: "Open the course in Canvas, sign in through your school, then ask your assistant again.",
  },
  canvas_read_failed: {
    title: "Canvas did not answer this read",
    detail: "Morrow asked Canvas for course information and Canvas did not return a usable answer. Nothing was changed.",
    action: "Ask your assistant for that read again in a moment.",
  },
  canvas_write_response_unknown: {
    title: "Morrow could not confirm this change",
    detail: "Canvas received the request and the answer did not arrive, so Morrow cannot say whether the change landed.",
    action: "Open the course and check the change before asking again.",
  },
  moodle_session_expired: {
    title: "Moodle signed you out",
    detail: "Morrow sent nothing. Your Moodle sign-in ended before Moodle would answer.",
    action: "Open the course in Moodle, sign in, then ask your assistant again.",
  },
  moodle_capability_denied: {
    title: "This Moodle account is not allowed to do that",
    detail: "Moodle refused the step because this account does not hold the capability it needs.",
    action: "Ask a Moodle administrator for that capability, then try again.",
  },
  moodle_ajax_failed: {
    title: "Moodle did not answer this step",
    detail: "Morrow asked Moodle for course information and Moodle answered with a failure.",
    action: "Try again in a moment. If it continues, open the course in Moodle and check it there.",
  },
  course_binding_mismatch: {
    title: "That request names a course you have not selected",
    detail: "Morrow sent nothing. Morrow reads and changes only the courses you selected in Courses & access.",
    action: "Select that course in Courses & access, or ask your assistant to work in a selected course.",
  },
  course_scope_required: {
    title: "That change needs a step Morrow cannot take here",
    detail: "Morrow sent nothing. This change needs an LTI tool's own authorization, or the bytes of a file that only Morrow's reviewed file transfer carries.",
    action: "Make an LTI service change from the LTI tool. To add a file, ask your assistant to use Morrow's file transfer.",
  },
  edit_policy_stale: {
    title: "Edit access changed before this change was sent",
    detail: "Morrow sent nothing. The Edit access for this course changed after the change was prepared.",
    action: "Ask your assistant to prepare the change again, then review it.",
  },
  edit_policy_rule_refused: {
    title: "That change is outside the Edit access you gave",
    detail: "Morrow sent nothing. The change is not one of the change types selected for this course.",
    action: "Open Courses & access to see the selected change types, or keep the change in Ask first for your review.",
  },
  edit_policy_page_missing: {
    title: "That page is not in the course",
    detail: "Morrow sent nothing. Canvas would create this page, and Edit access changes only a page that already exists.",
    action: "Ask your assistant to check the page's name, or to add it as a new page.",
  },
  edit_policy_canvas_content_guard_required: {
    title: "That content repair needs the current page content",
    detail: "Morrow sent nothing. A Canvas content repair is sent only with the exact content it was prepared from.",
    action: "Ask your assistant to read the page again and prepare the repair from what it reads.",
  },
  canvas_hot_spot_upload_refused: {
    title: "Morrow could not confirm the image upload",
    detail: "The reviewed image bytes reached the upload host before the question step failed. Canvas exposes no way to withdraw them, so an unused image may remain in this course's media storage.",
    action: "Nothing was saved for the question. Review the change again to retry, or leave the image out of the question.",
  },
  write_outcome_unknown: {
    title: "Morrow could not confirm what this change saved",
    detail: "The change was sent, and Morrow could not read back whether the course saved it.",
    action: "Ask your assistant to check this change before you make it again. Do not repeat the change.",
  },
  effect_receipt_refused: {
    title: "Morrow will not send this change a second time",
    detail: "Morrow sends each reviewed change once. This one arrived with an approval that is missing, already used, or older than the changes Morrow still holds a record of.",
    action: "Ask your assistant to check the earlier result before it prepares a new change.",
  },
  provider_effect_target_conflict: {
    title: "An earlier change to the same course item is unresolved",
    detail: "Morrow sent nothing. An earlier change to this exact item has no confirmed result yet.",
    action: "Ask your assistant to check that earlier request. If Morrow cannot check it, open that item in your course and confirm it yourself.",
  },
  bridge_maintenance_unavailable: {
    title: "Morrow could not run that upkeep step in Chrome",
    detail: "Morrow Bridge could not complete an upkeep request from Morrow, so nothing changed.",
    action: "Try again. If it continues, reload Morrow Bridge on the Chrome extensions page.",
  },
  moodle_extension_upload_failed: {
    title: "The Moodle file was not uploaded",
    detail: "Morrow prepared the file on this computer, but the upload from Morrow Bridge did not finish. Nothing was saved in the course.",
    action: "Keep the Moodle course open and ask your assistant to try the upload again.",
  },
  canvas_file_storage_access_required: {
    title: "Course file access is off",
    detail: "Morrow reads course file content, and sends a reviewed image to a course, only while course file access is on, and it is off.",
    action: "Open Courses & access, then turn on course file access.",
  },
};

// Chrome raises these itself when it cannot deliver a request to the Morrow Bridge background
// worker, or when Morrow Bridge was reloaded under an open page. They arrive as Chrome runtime text
// rather than as a Morrow Bridge code, so they are named here before the copy is read.
const CHROME_RUNTIME_CODES = {
  "Could not establish connection. Receiving end does not exist.": "bridge_extension_unreachable",
  "The message port closed before a response was received.": "bridge_extension_unreachable",
  "Extension context invalidated.": "bridge_extension_reloaded",
};

const CODE_SHAPE = /^[a-z][a-z0-9_]{2,80}$/;

/** Every code this file explains. */
export const PROBLEM_CODES = Object.freeze(Object.keys(COPY));

/**
 * The code to read copy for, from whatever a failed request threw: the code a page raised itself,
 * the code the service worker answered with, or the text Chrome raised. Anything else is the one
 * failure Morrow Bridge cannot name, which has its own copy rather than an invented code.
 */
export function problemCode(cause) {
  const text = String(cause?.code || cause?.message || cause || "").trim();
  if (Object.hasOwn(CHROME_RUNTIME_CODES, text)) return CHROME_RUNTIME_CODES[text];
  return CODE_SHAPE.test(text) ? text : "bridge_request_failed";
}

/** One code as a title, an explanation and a next action. */
export function problemCopy(code) {
  const key = typeof code === "string" ? code.trim() : "";
  const known = Object.hasOwn(COPY, key) ? COPY[key] : null;
  return Object.freeze(known ? { code: key, known: true, ...known } : {
    code: key,
    known: false,
    title: "Morrow could not complete that step",
    detail: `Morrow Bridge reported a state this version does not explain: ${key || "no state name"}.`,
    action: "Try again. If it continues, open the setup guide and give that exact state name when you ask for help.",
  });
}

/** The same three parts as one line, for a page that shows a problem in one region. */
export function problemText(code) {
  const copy = problemCopy(code);
  return `${copy.title}. ${copy.detail} ${copy.action}`;
}
