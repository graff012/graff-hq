# Export GRAFF HQ notes to Obsidian

GRAFF HQ can copy saved notes into an existing Obsidian vault on this laptop. It is disabled until you explicitly select a vault. PostgreSQL remains the source of truth; GRAFF HQ does not import changes from Obsidian or delete your notes.

The exporter currently requires Linux, a mounted `/proc`, GNU `ln` at `/usr/bin/ln`, and a vault filesystem that supports Linux `O_TMPFILE`. If any of these are unavailable, export fails safely and reports an error in the GRAFF HQ logs; no less secure file-writing fallback is used. The configured vault and managed directory must not be symbolic links.

1. Create or open a vault in Obsidian. Note its absolute folder path. Decide separately how you will sync that vault between your devices; GRAFF HQ does not provide device synchronization.
2. In your laptop terminal, open the existing settings file:

   ```sh
   cd ~/CODE/graff-hq
   nvim .env
   ```

3. Add or update this line with your actual vault folder. Keep the quotes if the path contains spaces:

   ```dotenv
   OBSIDIAN_VAULT_PATH='/absolute/path/to/your/Obsidian Vault'
   ```

   The folder must already exist and be a real directory, not a symbolic link. Only select a vault you want GRAFF HQ to write to. If you allow more than one Telegram user, set `WORK_OWNER_TELEGRAM_ID` to the one whose notes should be exported.

4. Save and close the file. Restart the bot. The exporter checks for saved notes at startup and about once a minute while GRAFF HQ runs. It creates a `GRAFF HQ` folder inside the selected vault and one Markdown file per saved note. In Telegram, try `/note An idea to save` and look for the note in Obsidian.
5. To stop exporting new notes, remove the path or set `OBSIDIAN_VAULT_PATH=` and restart the bot. Existing Markdown files remain in the vault.

Files have stable note IDs in their filenames. Writes use unnamed temporary files that disappear after a crash, and are published atomically without overwriting existing files. If you edit an exported note in Obsidian, GRAFF HQ keeps your edited file and reports a conflict in its local logs; it does not merge the edit into PostgreSQL. This first version is **one-way export**, not two-way synchronization. If a note is deleted from the vault while it still exists in PostgreSQL, the exporter will create it again on its next pass. A local user with permission to move the opened vault directory can still move its contents; file permissions and vault sync settings remain your responsibility.

Your notes become normal files in the vault, so whatever vault sync or backup service you choose may receive their contents. Live vault/device synchronization still needs verification on your own devices. The laptop and bot must be running for new notes to appear.
