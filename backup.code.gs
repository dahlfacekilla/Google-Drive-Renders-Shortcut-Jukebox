

/**
 * ============== CONFIG ==============
 * Set these before running.
 */
const DEST_FOLDER_ID = '1CR5hQKLsv4aSxFHNWl5VORAxrKpIEV7z';
const ROOT_FOLDER_IDS = [
  '1nkegLvBo9CTjrQz7tzPe92KbH33qRh52',
  // add more if you want
];

// 👉 NEW: where the text report should be saved
const REPORT_FOLDER_ID = '1Kx8jmPfRgtM2ZTB0wnl4Yx5mtL9JIS19';
const REPORT_FILE_NAME = 'Renders Jukebox — Last Run.txt';

// Extensions we care about
const ALLOWED_EXTENSIONS = new Set(['wav', 'mp3']);

// Skip these folder names anywhere in the tree
const EXCLUDED_FOLDER_NAMES = new Set([
  'Samples',
  'Recording',
  'Ableton Project Info',
  'Processed',
  'Backups',
  '_Backup',
  '.Trash',
]);

// Behavior toggles
const CREATE_ALL_AUDIO_SHORTCUTS = false;  // true = add ALL .wav/.mp3 found; false = newest per folder
const MAX_SHORTCUTS_PER_RUN = 800;         // safety cap per run so we don’t time out

// Minimum file size (bytes) to consider as a valid render (0 to disable)
const MIN_BYTES = 200 * 1024; // 200 KB
// ============ END CONFIG ============


// --- Run metrics (for the report) ---
const RunStats = {
  startedAtISO: '',
  finishedAtISO: '',
  roots: [],
  destFolderId: '',
  mode: '',
  minBytes: 0,
  createdCount: 0,
  skippedTinyCount: 0,
  skippedDuplicateCount: 0,
  foldersVisited: 0,
  audioFilesSeen: 0,
  createdNames: [],       // sample of names created (first ~30)
  errors: []              // collect error strings
};


/**
 * Main: recursively crawl your ROOT_FOLDER_IDS and create shortcuts as we go.
 */
function buildRenderShortcuts_Simple() {
  if (!DEST_FOLDER_ID || ROOT_FOLDER_IDS.length === 0) {
    throw new Error('Please configure DEST_FOLDER_ID and ROOT_FOLDER_IDS.');
  }
  if (!REPORT_FOLDER_ID) {
    throw new Error('Please set REPORT_FOLDER_ID to write the last-run report.');
  }

  // Init run stats
  RunStats.startedAtISO = new Date().toISOString();
  RunStats.roots = [...ROOT_FOLDER_IDS];
  RunStats.destFolderId = DEST_FOLDER_ID;
  RunStats.mode = CREATE_ALL_AUDIO_SHORTCUTS ? 'ALL_AUDIO' : 'NEWEST_PER_FOLDER';
  RunStats.minBytes = MIN_BYTES;

  // Preload existing targets (file IDs already shortcut-ed in DEST) to avoid duplicates
  const existingTargets = listExistingShortcutTargetsV3(DEST_FOLDER_ID);

  let created = 0;

  for (const rootId of ROOT_FOLDER_IDS) {
    const root = DriveApp.getFolderById(rootId);
    created += crawlAndShortcut(root, existingTargets, MAX_SHORTCUTS_PER_RUN - created);
    if (created >= MAX_SHORTCUTS_PER_RUN) break;
  }

  RunStats.createdCount = created;
  RunStats.finishedAtISO = new Date().toISOString();

  Logger.log(`Done. Created ${created} shortcuts this run.`);

  // Write the report
  try {
    writeLastRunReport();
  } catch (e) {
    Logger.log('! Failed to write report: ' + e);
  }
}


/**
 * Recursively walk a folder tree.
 * - If CREATE_ALL_AUDIO_SHORTCUTS = true, create shortcuts for ALL audio files in each folder.
 * - Else, pick the newest audio in that folder only.
 */
function crawlAndShortcut(folder, existingTargets, remainingBudget) {
  if (remainingBudget <= 0) return 0;
  if (folder.isTrashed()) return 0;

  RunStats.foldersVisited++;

  const folderName = folder.getName();
  if (EXCLUDED_FOLDER_NAMES.has(folderName) || folderName.startsWith('.')) return 0;

  let createdHere = 0;

  // Gather audio files in this folder
  const audioFiles = [];
  const files = folder.getFiles();
  while (files.hasNext()) {
    const f = files.next();
    if (f.isTrashed()) continue;

    const name = f.getName();
    if (name.startsWith('._')) continue; // ignore AppleDouble

    // Quick extension filter
    const ext = name.includes('.') ? name.split('.').pop().toLowerCase() : '';
    if (!ALLOWED_EXTENSIONS.has(ext)) continue;

    // Size guard (skip zero-byte/tiny files)
    try {
      if (MIN_BYTES > 0 && typeof f.getSize === 'function' && f.getSize() < MIN_BYTES) {
        RunStats.skippedTinyCount++;
        Logger.log(`~ Skip tiny file (${f.getSize()} bytes): ${name}`);
        continue;
      }
    } catch (e) {
      // If size is unavailable, we won't exclude based on size.
    }

    audioFiles.push(f);
  }

  RunStats.audioFilesSeen += audioFiles.length;

  if (audioFiles.length > 0) {
    if (CREATE_ALL_AUDIO_SHORTCUTS) {
      // Create shortcuts for all audio files in this folder (budget permitting)
      for (const f of audioFiles) {
        if (remainingBudget - createdHere <= 0) break;

        const fileId = f.getId();
        if (existingTargets.has(fileId)) {
          RunStats.skippedDuplicateCount++;
          continue; // already added previously
        }

        const ok = createShortcutV3Safe(f.getName(), fileId, DEST_FOLDER_ID);
        if (ok) {
          existingTargets.add(fileId);
          createdHere++;
          if (RunStats.createdNames.length < 30) RunStats.createdNames.push(f.getName());
          Logger.log(`+ ${f.getName()}`);
        }
      }
    } else {
      // Keep only the newest file IN THIS FOLDER
      let newest = null;
      for (const f of audioFiles) {
        let mod = Date.now();
        try {
          mod = typeof f.getLastUpdated === 'function' ? f.getLastUpdated().getTime() : Date.now();
        } catch (e) {}
        if (!newest || mod > newest.modified) {
          newest = { file: f, modified: mod };
        }
      }
      if (newest && (remainingBudget - createdHere) > 0) {
        const fileId = newest.file.getId();
        if (!existingTargets.has(fileId)) {
          const ok = createShortcutV3Safe(newest.file.getName(), fileId, DEST_FOLDER_ID);
          if (ok) {
            existingTargets.add(fileId);
            createdHere++;
            if (RunStats.createdNames.length < 30) RunStats.createdNames.push(newest.file.getName());
            Logger.log(`+ (newest in folder) ${newest.file.getName()}`);
          }
        } else {
          RunStats.skippedDuplicateCount++;
        }
      }
    }
  }

  // Recurse into subfolders
  const subs = folder.getFolders();
  while (subs.hasNext()) {
    if (remainingBudget - createdHere <= 0) break;
    const sub = subs.next();
    createdHere += crawlAndShortcut(sub, existingTargets, remainingBudget - createdHere);
  }

  return createdHere;
}


/** Create a shortcut (Drive Advanced v3; Shared-Drive safe) */
function createShortcutV3Safe(shortcutName, targetFileId, destFolderId) {
  try {
    Drive.Files.create(
      {
        name: shortcutName,
        mimeType: 'application/vnd.google-apps.shortcut',
        shortcutDetails: { targetId: targetFileId },
        parents: [destFolderId], // v3 requires an array of strings
      },
      null,
      { supportsAllDrives: true, fields: 'id,name,parents' }
    );
    return true;
  } catch (e) {
    RunStats.errors.push(`Create failed for ${shortcutName} (${targetFileId}): ${e}`);
    Logger.log('! Failed create for %s (%s): %s', shortcutName, targetFileId, e);
    return false;
  }
}

/** Read existing shortcut target IDs in destination (avoid duplicates) — v3 + Shared-Drive safe */
function listExistingShortcutTargetsV3(destFolderId) {
  const ids = new Set();
  let pageToken = null;
  do {
    const res = Drive.Files.list({
      q: `'${destFolderId}' in parents and mimeType='application/vnd.google-apps.shortcut' and trashed=false`,
      fields: 'nextPageToken, files(shortcutDetails/targetId)',
      pageSize: 1000,
      pageToken,
      supportsAllDrives: true,
      includeItemsFromAllDrives: true
    });
    (res.files || []).forEach(s => {
      const t = s.shortcutDetails && s.shortcutDetails.targetId;
      if (t) ids.add(t);
    });
    pageToken = res.nextPageToken;
  } while (pageToken);
  return ids;
}


/**
 * Write/overwrite a single text file with last-run info in REPORT_FOLDER_ID.
 */
function writeLastRunReport() {
  const folder = DriveApp.getFolderById(REPORT_FOLDER_ID);

  const lines = [];
  lines.push('Renders Jukebox — Last Run');
  lines.push('===========================');
  lines.push(`Started:   ${RunStats.startedAtISO}`);
  lines.push(`Finished:  ${RunStats.finishedAtISO}`);
  lines.push('');
  lines.push(`Destination folder ID: ${RunStats.destFolderId}`);
  lines.push(`Roots: ${RunStats.roots.join(', ')}`);
  lines.push(`Mode: ${RunStats.mode}`);
  lines.push(`Min bytes: ${RunStats.minBytes}`);
  lines.push('');
  lines.push(`Folders visited: ${RunStats.foldersVisited}`);
  lines.push(`Audio files seen (post-filters): ${RunStats.audioFilesSeen}`);
  lines.push(`Shortcuts created: ${RunStats.createdCount}`);
  lines.push(`Skipped duplicates: ${RunStats.skippedDuplicateCount}`);
  lines.push(`Skipped tiny files: ${RunStats.skippedTinyCount}`);
  if (RunStats.createdNames.length) {
    lines.push('');
    lines.push('Created (sample):');
    RunStats.createdNames.forEach(n => lines.push(`  - ${n}`));
  }
  if (RunStats.errors.length) {
    lines.push('');
    lines.push('Errors:');
    RunStats.errors.forEach(e => lines.push(`  - ${e}`));
  }
  const content = lines.join('\n') + '\n';

  // Find existing report file by name in the report folder
  let reportFile = null;
  const files = folder.getFilesByName(REPORT_FILE_NAME);
  if (files.hasNext()) {
    reportFile = files.next();
    // Overwrite content
    reportFile.setContent(content);
  } else {
    // Create new text file
    reportFile = folder.createFile(REPORT_FILE_NAME, content, MimeType.PLAIN_TEXT);
  }

  Logger.log(`Report written: ${REPORT_FILE_NAME} (${reportFile.getId()})`);
}


/**
 * Optional helper: clear all shortcuts in the destination folder (originals untouched).
 */
function clearAllShortcutsInDest() {
  let pageToken = null;
  do {
    const res = Drive.Files.list({
      q: `'${DEST_FOLDER_ID}' in parents and mimeType='application/vnd.google-apps.shortcut' and trashed=false`,
      fields: 'nextPageToken, files(id, name)',
      pageSize: 1000,
      pageToken,
      supportsAllDrives: true,
      includeItemsFromAllDrives: true
    });
    (res.files || []).forEach(s => {
      try { Drive.Files.trash(s.id); } catch (e) {}
    });
    pageToken = res.nextPageToken;
  } while (pageToken);
}
