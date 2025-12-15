/**
 * @name FeckOff
 * @version 2.2.0
 * @description Bulk mute/unmute/leave Discord servers. Live notification monitoring to find annoying servers.
 * @author YouStayGold
 */

module.exports = class FeckOff {
  constructor() {
    this.keyHeld = false;
    this.handleKeyDown = this.handleKeyDown.bind(this);
    this.handleKeyUp   = this.handleKeyUp.bind(this);
    this.handleClick   = this.handleClick.bind(this);
    this.handleSettingsShortcut = this.handleSettingsShortcut.bind(this);

    // notification tracking
    this.notificationCounts = {};
    this.notificationMonitorActive = false;
    this.notificationUpdateCallbacks = [];

    // guild cache
    this.guildArrayCache = null;
    this.guildCacheTime = 0;

    // settings modal
    this.settingsModal = null;

    // load saved stuff
    this.selectedServers = BdApi.Data.load('FeckOff', 'selectedServers') || [];
    this.leaveKey = BdApi.Data.load('FeckOff', 'leaveKey') || 'Backspace';
    const loadedShortcut = BdApi.Data.load('FeckOff', 'settingsShortcut');
    // Migrate old string format to new object format
    this.settingsShortcut = (typeof loadedShortcut === 'string')
      ? { key: loadedShortcut, ctrl: true, shift: true, alt: false }
      : (loadedShortcut || { key: 'KeyF', ctrl: true, shift: true, alt: false });
    this.sortMode = BdApi.Data.load('FeckOff', 'sortMode') || 'alpha-asc';
    this.muteSettings = BdApi.Data.load('FeckOff', 'muteSettings') || {
      muteDuration: null,
      notificationLevel: 2,
      suppressEveryone: true,
      suppressRoles: true,
      suppressHighlights: true,
      mobilePush: false
    };
  }

  start() {
    console.log('[FeckOff] plugin starting');
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup',   this.handleKeyUp);
    window.addEventListener('keydown', this.handleSettingsShortcut);
    document.addEventListener('click', this.handleClick, true);

    // patch dispatch to catch notifications
    this.patchDispatcher();
  }

  stop() {
    console.log('[FeckOff] plugin stopping');
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup',   this.handleKeyUp);
    window.removeEventListener('keydown', this.handleSettingsShortcut);
    document.removeEventListener('click', this.handleClick, true);

    // close settings modal if open
    if (this.settingsModal && document.body.contains(this.settingsModal)) {
      document.body.removeChild(this.settingsModal);
    }

    // unpatch dispatcher
    BdApi.Patcher.unpatchAll('FeckOff');
  }

  patchDispatcher() {
    const DispatchApiUtils = BdApi.Webpack.getByKeys('dispatch', 'isDispatching');
    if (!DispatchApiUtils) {
      console.error('[FeckOff] Could not find DispatchApiUtils');
      return;
    }

    console.log('[FeckOff] Patching dispatcher for notification monitoring');

    BdApi.Patcher.before('FeckOff', DispatchApiUtils, 'dispatch', (_, [event]) => {
      if (!this.notificationMonitorActive) return;

      if (event && event.type === 'MESSAGE_CREATE') {
        const message = event.message;
        if (!message || !message.guild_id) return;

        const guildId = message.guild_id;

        // increment notification count for this guild
        this.notificationCounts[guildId] = (this.notificationCounts[guildId] || 0) + 1;

        // notify any listeners
        this.notificationUpdateCallbacks.forEach(cb => {
          try {
            cb(guildId, this.notificationCounts[guildId]);
          } catch (err) {
            console.error('[FeckOff] Error in notification callback:', err);
          }
        });
      }
    });
  }

  startNotificationMonitoring(callback) {
    console.log('[FeckOff] Starting notification monitoring');
    this.notificationCounts = {};
    this.notificationMonitorActive = true;

    if (callback) {
      this.notificationUpdateCallbacks.push(callback);
    }
  }

  stopNotificationMonitoring() {
    console.log('[FeckOff] Stopping notification monitoring');
    this.notificationMonitorActive = false;
    this.notificationUpdateCallbacks = [];
  }

  resetNotificationCounts() {
    console.log('[FeckOff] Resetting notification counts');
    this.notificationCounts = {};
  }

  handleKeyDown(e) {
    if (e.code === this.leaveKey) this.keyHeld = true;
  }

  handleKeyUp(e) {
    if (e.code === this.leaveKey) this.keyHeld = false;
  }

  handleSettingsShortcut(e) {
    const shortcut = this.settingsShortcut;
    const safeFKeys = ['F2', 'F4', 'F8', 'F9'];

    // Check if the key code matches
    if (e.code !== shortcut.key) return;

    // Check if modifiers match
    const modifiersMatch =
      e.ctrlKey === shortcut.ctrl &&
      e.shiftKey === shortcut.shift &&
      e.altKey === shortcut.alt;

    if (modifiersMatch) {
      e.preventDefault();
      console.log('[FeckOff] Settings shortcut triggered');
      this.openSettingsModal();
    }
  }

  handleClick(event) {
    if (!this.keyHeld || event.button !== 0) return;

    const iconEl = event.target.closest('[data-list-item-id]');
    if (!iconEl) return;

    const raw = iconEl.getAttribute('data-list-item-id');
    const m = raw && raw.match(/\d+/);
    if (!m) return;

    const guildId = m[0];
    console.log('[FeckOff] leaving server:', guildId);

    const guildActions = BdApi.Webpack.getByKeys('leaveGuild');
    if (!guildActions || typeof guildActions.leaveGuild !== 'function') {
      console.error('[FeckOff] Could not find leaveGuild action');
      return;
    }

    guildActions.leaveGuild(guildId);
    BdApi.showToast('Left server', { type: 'success' });

    event.preventDefault();
    event.stopPropagation();
  }

  async autoMuteServers(progressCallback) {
    const isUnmute = this.muteSettings.muteDuration === 'unmute';
    console.log(`[FeckOff] ${isUnmute ? 'Unmuting' : 'Muting'} servers...`);

    if (this.selectedServers.length === 0) {
      BdApi.showToast('No servers selected', { type: 'error' });
      return;
    }

    const notificationSettings = BdApi.Webpack.getByKeys('updateGuildNotificationSettings');
    if (!notificationSettings) {
      console.error('[FeckOff] Could not find notification settings module');
      return;
    }

    const guildIds = this.selectedServers;
    let processedCount = 0;

    // calc mute end time for time-based mutes
    let muteConfig = null;
    if (this.muteSettings.muteDuration && this.muteSettings.muteDuration !== 'unmute') {
      const now = new Date();
      const endTime = new Date(now.getTime() + this.muteSettings.muteDuration * 60000);
      muteConfig = {
        selected_time_window: this.muteSettings.muteDuration * 60,
        end_time: endTime.toISOString()
      };
    }

    const totalServers = guildIds.length;

    if (progressCallback) {
      progressCallback(processedCount, totalServers, 'processing');
    }

    // process servers one at a time w/ delays
    let hitRateLimit = false; // Track rate limit status across ALL servers

    for (let i = 0; i < guildIds.length; i++) {
      const guildId = guildIds[i];
      let retries = 0;
      let success = false;

      // Retry indefinitely until success
      while (!success) {
        try {
          const settings = {
            message_notifications: this.muteSettings.notificationLevel,
            suppress_everyone: this.muteSettings.suppressEveryone,
            suppress_roles: this.muteSettings.suppressRoles,
            mobile_push: this.muteSettings.mobilePush
          };

          if (isUnmute) {
            settings.muted = false;
            settings.mute_scheduled_events = false; // Always uncheck suppress highlights when unmuting
          } else {
            if (muteConfig) {
              settings.mute_config = muteConfig;
            } else {
              settings.muted = true;
            }
            // Only apply suppress highlights setting when muting
            if (this.muteSettings.suppressHighlights !== undefined) {
              settings.mute_scheduled_events = this.muteSettings.suppressHighlights;
            }
          }

          await notificationSettings.updateGuildNotificationSettings(guildId, settings);
          processedCount++;
          success = true;

          // Log successful change with server name
          const guildStore = BdApi.Webpack.getByKeys('getGuild', 'getGuilds');
          const guild = guildStore?.getGuild(guildId);
          const guildName = guild?.name || guildId;
          console.log(`Applied changes to ${guildName}!`);

          if (progressCallback) {
            progressCallback(processedCount, totalServers, 'processing');
          }

          // Much longer delay if we hit rate limits before, default 800ms
          const delay = hitRateLimit ? 5000 : 800;
          await new Promise(resolve => setTimeout(resolve, delay));
        } catch (error) {
          console.log('[FeckOff] Caught error:', error);

          // retry with incremental backoff if rate limited
          const is429 = error?.status === 429 ||
                        error?.body?.message?.includes('rate limit') ||
                        error?.text?.includes('rate limit') ||
                        error?.message?.includes('429') ||
                        error?.message?.includes('Too Many Requests');

          if (is429) {
            hitRateLimit = true;
            retries++;

            // Get server name for logging
            const guildStore = BdApi.Webpack.getByKeys('getGuild', 'getGuilds');
            const guild = guildStore?.getGuild(guildId);
            const guildName = guild?.name || guildId;
            console.log(`Failed to apply changes to ${guildName}... retrying.`);

            // Incremental backoff: 1.5s, 3s, 5s, 8s, 12s, 15s, 18s, 21s... capped at 3 minutes
            let waitTime;
            if (retries === 1) {
              waitTime = 1500;
            } else if (retries === 2) {
              waitTime = 3000;
            } else if (retries === 3) {
              waitTime = 5000;
            } else if (retries === 4) {
              waitTime = 8000;
            } else if (retries === 5) {
              waitTime = 12000;
            } else {
              // After 5th retry, increase by 3 seconds each time, capped at 3 minutes
              waitTime = Math.min(12000 + ((retries - 5) * 3000), 180000);
            }
            await new Promise(resolve => setTimeout(resolve, waitTime));
          } else {
            console.error(`[FeckOff] Failed to ${isUnmute ? 'unmute' : 'mute'} server ${guildId}:`, error);
            break;
          }
        }
      }
    }

    if (progressCallback) {
      progressCallback(processedCount, totalServers, 'complete');
    }
  }

  async buildGuildArray() {
    const guildStore = BdApi.Webpack.getByKeys('getGuild', 'getGuilds');
    if (!guildStore) return [];

    const guildIds = Object.keys(guildStore.getGuilds ? guildStore.getGuilds() : {});
    const guildArray = [];

    for (const id of guildIds) {
      const guild = guildStore.getGuild(id);
      if (guild && guild.name) {
        let iconUrl = null;
        if (guild.icon) {
          iconUrl = `https://cdn.discordapp.com/icons/${id}/${guild.icon}.${guild.icon.startsWith('a_') ? 'gif' : 'png'}?size=32`;
        }

        guildArray.push({
          id,
          name: guild.name,
          iconUrl,
          memberCount: guild.premiumSubscriberCount || 0,
          joinedAt: guild.joinedAt ? new Date(guild.joinedAt).getTime() : 0
        });
      }

      // Yield to event loop every 50 guilds
      if (guildArray.length % 50 === 0) {
        await new Promise(resolve => setTimeout(resolve, 0));
      }
    }

    this.guildArrayCache = guildArray;
    this.guildCacheTime = Date.now();
    return guildArray;
  }

  openSettingsModal() {
    console.log('[FeckOff] Opening settings modal');

    // Close existing modal if open
    if (this.settingsModal && document.body.contains(this.settingsModal)) {
      document.body.removeChild(this.settingsModal);
      this.settingsModal = null;
      return; // Toggle behavior
    }

    // Create modal overlay
    const modal = document.createElement('div');
    modal.style.position = 'fixed';
    modal.style.top = '0';
    modal.style.left = '0';
    modal.style.width = '100%';
    modal.style.height = '100%';
    modal.style.backgroundColor = 'rgba(0, 0, 0, 0.85)';
    modal.style.display = 'flex';
    modal.style.alignItems = 'center';
    modal.style.justifyContent = 'center';
    modal.style.zIndex = '10000';

    // Create settings container
    const settingsContainer = document.createElement('div');
    settingsContainer.style.backgroundColor = '#2b2d31';
    settingsContainer.style.borderRadius = '12px';
    settingsContainer.style.maxWidth = '800px';
    settingsContainer.style.width = '90%';
    settingsContainer.style.maxHeight = '90vh';
    settingsContainer.style.display = 'flex';
    settingsContainer.style.flexDirection = 'column';
    settingsContainer.style.position = 'relative';
    settingsContainer.style.overflow = 'hidden';
    settingsContainer.style.boxShadow = '0 8px 32px rgba(0,0,0,0.5)';

    // Header section (fixed)
    const header = document.createElement('div');
    header.style.padding = '20px 24px';
    header.style.backgroundColor = '#1e1f22';
    header.style.borderBottom = '1px solid #3f4147';
    header.style.display = 'flex';
    header.style.alignItems = 'center';
    header.style.justifyContent = 'space-between';

    const title = document.createElement('h2');
    title.textContent = 'FeckOff Settings';
    title.style.color = '#ffffff';
    title.style.margin = '0';
    title.style.fontSize = '24px';
    title.style.fontWeight = '700';
    title.style.letterSpacing = '0.5px';
    title.style.textShadow = '0 1px 2px rgba(0,0,0,0.3)';
    header.appendChild(title);

    // Add close button (X in header)
    const closeButton = document.createElement('button');
    closeButton.textContent = '×';
    closeButton.style.background = 'transparent';
    closeButton.style.border = 'none';
    closeButton.style.color = 'var(--text-muted)';
    closeButton.style.fontSize = '32px';
    closeButton.style.cursor = 'pointer';
    closeButton.style.width = '32px';
    closeButton.style.height = '32px';
    closeButton.style.display = 'flex';
    closeButton.style.alignItems = 'center';
    closeButton.style.justifyContent = 'center';
    closeButton.style.lineHeight = '1';
    closeButton.style.padding = '0';
    closeButton.onmouseover = () => closeButton.style.color = 'white';
    closeButton.onmouseout = () => closeButton.style.color = 'var(--text-muted)';
    // Will set onclick after scrollbarStyle is created
    header.appendChild(closeButton);
    settingsContainer.appendChild(header);

    // Scrollable content section
    const contentWrapper = document.createElement('div');
    contentWrapper.style.overflowY = 'auto';
    contentWrapper.style.padding = '24px';
    contentWrapper.style.flex = '1';
    contentWrapper.style.backgroundColor = '#2b2d31';

    // Add custom scrollbar styling
    const scrollbarStyle = document.createElement('style');
    const scrollbarId = 'feckoff-modal-scrollbar-' + Date.now();
    contentWrapper.id = scrollbarId;
    scrollbarStyle.textContent = `
      #${scrollbarId}::-webkit-scrollbar {
        width: 14px;
      }
      #${scrollbarId}::-webkit-scrollbar-track {
        background: #26292e;
        border-radius: 8px;
      }
      #${scrollbarId}::-webkit-scrollbar-thumb {
        background: #1a1c20;
        border: 3px solid #26292e;
        border-radius: 8px;
      }
      #${scrollbarId}::-webkit-scrollbar-thumb:hover {
        background: #141619;
      }
    `;
    document.head.appendChild(scrollbarStyle);

    // Get the settings panel content
    const settingsPanel = this.getSettingsPanel();
    contentWrapper.appendChild(settingsPanel);
    settingsContainer.appendChild(contentWrapper);

    // Cleanup function to remove modal and style
    const cleanupModal = () => {
      if (scrollbarStyle && scrollbarStyle.parentNode) {
        scrollbarStyle.parentNode.removeChild(scrollbarStyle);
      }
      if (modal.parentNode) {
        document.body.removeChild(modal);
      }
      this.settingsModal = null;
    };

    // Set close button onclick now that scrollbarStyle exists
    closeButton.onclick = cleanupModal;

    modal.appendChild(settingsContainer);
    document.body.appendChild(modal);
    this.settingsModal = modal;

    // Close on background click
    modal.onclick = (e) => {
      if (e.target === modal) {
        cleanupModal();
      }
    };

    // Close on Escape key
    const handleEscape = (e) => {
      if (e.key === 'Escape') {
        if (document.body.contains(modal)) {
          cleanupModal();
        }
        window.removeEventListener('keydown', handleEscape);
      }
    };
    window.addEventListener('keydown', handleEscape);
  }


  formatDuration(minutes) {
    if (minutes < 60) return `${minutes} minutes`;
    const hours = minutes / 60;
    if (hours === 1) return '1 hour';
    if (hours < 24) return `${hours} hours`;
    return '24 hours';
  }

  async leaveSelectedServers(selectedIds, progressCallback) {
    if (selectedIds.length === 0) {
      BdApi.showToast('No servers selected', { type: 'error' });
      return;
    }

    const guildStore = BdApi.Webpack.getByKeys('getGuild', 'getGuilds');
    const guildActions = BdApi.Webpack.getByKeys('leaveGuild');

    if (!guildActions || typeof guildActions.leaveGuild !== 'function') {
      BdApi.showToast('Could not access leave guild function', { type: 'error' });
      return;
    }

    // Reset cancel flag
    this.cancelLeaveOperation = false;

    let leftCount = 0;
    let skippedCount = 0;
    const totalServers = selectedIds.length;

    if (progressCallback) {
      progressCallback(leftCount, totalServers, 'processing', 0, null);
    }

    // 3-second safety window before first leave
    if (selectedIds.length > 0) {
      const firstGuild = guildStore?.getGuild(selectedIds[0]);
      const firstName = firstGuild?.name || 'Unknown Server';

      let safetyCountdown = 3;
      while (safetyCountdown > 0) {
        if (this.cancelLeaveOperation) {
          if (progressCallback) {
            progressCallback(0, totalServers, 'cancelled', 0, null);
          }
          return;
        }

        if (progressCallback) {
          progressCallback(0, totalServers, 'safety', safetyCountdown, firstName);
        }
        await new Promise(resolve => setTimeout(resolve, 1000));
        safetyCountdown--;
      }
    }

    for (let i = 0; i < selectedIds.length; i++) {
      // Check for cancellation
      if (this.cancelLeaveOperation) {
        if (progressCallback) {
          progressCallback(leftCount, totalServers, 'cancelled', 0, null);
        }
        BdApi.showToast(`Cancelled after leaving ${leftCount} server(s)`, { type: 'info' });
        return;
      }

      const guildId = selectedIds[i];
      const guild = guildStore?.getGuild(guildId);
      const guildName = guild?.name || 'Unknown Server';

      // skip servers the user owns
      if (guild && guild.ownerId === BdApi.Webpack.getByKeys('getCurrentUser')?.getCurrentUser()?.id) {
        console.log(`[FeckOff] Skipping ${guildName} - you own this server`);
        skippedCount++;
        if (progressCallback) {
          progressCallback(leftCount, totalServers, 'skipped-owned', 0, guildName);
        }
        // Show error for 2 seconds before continuing
        await new Promise(resolve => setTimeout(resolve, 2000));
        continue;
      }

      // Try with exponential backoff on rate limit
      const maxRetries = 5;
      let retries = 0;
      let success = false;

      while (retries <= maxRetries && !success) {
        // Check for cancellation
        if (this.cancelLeaveOperation) {
          if (progressCallback) {
            progressCallback(leftCount, totalServers, 'cancelled', 0, null);
          }
          BdApi.showToast(`Cancelled after leaving ${leftCount} server(s)`, { type: 'info' });
          return;
        }

        try {
          // Show which server we're about to leave
          if (progressCallback) {
            progressCallback(leftCount, totalServers, 'leaving', 0, guildName);
          }

          await guildActions.leaveGuild(guildId);
          leftCount++;
          console.log(`[FeckOff] Left server: ${guildName}`);
          success = true;

          if (progressCallback) {
            progressCallback(leftCount, totalServers, 'processing', 0, null);
          }

          // Random delay between 3-8 seconds to avoid rate limiting (skip on last server)
          if (i < selectedIds.length - 1) {
            const delayMs = Math.floor(Math.random() * (8000 - 3000 + 1)) + 3000;
            let remainingSeconds = Math.ceil(delayMs / 1000);

            // Show next server name
            const nextGuild = guildStore?.getGuild(selectedIds[i + 1]);
            const nextGuildName = nextGuild?.name || 'Unknown Server';

            // Countdown timer - update every second
            while (remainingSeconds > 0) {
              // Check for cancellation during wait
              if (this.cancelLeaveOperation) {
                if (progressCallback) {
                  progressCallback(leftCount, totalServers, 'cancelled', 0, null);
                }
                BdApi.showToast(`Cancelled after leaving ${leftCount} server(s)`, { type: 'info' });
                return;
              }

              if (progressCallback) {
                progressCallback(leftCount, totalServers, 'waiting', remainingSeconds, nextGuildName);
              }
              await new Promise(resolve => setTimeout(resolve, 1000));
              remainingSeconds--;
            }
          }
        } catch (error) {
          // Retry with exponential backoff if rate limited
          if (error?.status === 429 || error?.message?.includes('429') || error?.message?.includes('Too Many Requests')) {
            retries++;
            if (retries <= maxRetries) {
              const waitTimeMs = Math.pow(2, retries) * 2000;
              let remainingSeconds = Math.ceil(waitTimeMs / 1000);

              console.log(`[FeckOff] Rate limited, waiting ${remainingSeconds}s before retry ${retries}/${maxRetries}`);

              // Countdown for rate limit wait
              while (remainingSeconds > 0) {
                // Check for cancellation during rate limit wait
                if (this.cancelLeaveOperation) {
                  if (progressCallback) {
                    progressCallback(leftCount, totalServers, 'cancelled', 0, null);
                  }
                  BdApi.showToast(`Cancelled after leaving ${leftCount} server(s)`, { type: 'info' });
                  return;
                }

                if (progressCallback) {
                  progressCallback(leftCount, totalServers, 'rate-limited', remainingSeconds, guildName);
                }
                await new Promise(resolve => setTimeout(resolve, 1000));
                remainingSeconds--;
              }
            } else {
              console.error(`[FeckOff] Failed to leave server ${guildId} after ${maxRetries} retries`);
              skippedCount++;
              break;
            }
          } else {
            console.error(`[FeckOff] Failed to leave server ${guildId}:`, error);
            skippedCount++;
            break;
          }
        }
      }
    }

    if (progressCallback) {
      progressCallback(leftCount, totalServers, 'complete', 0, null);
    }

    if (leftCount > 0) {
      BdApi.showToast(`Left ${leftCount} server(s)${skippedCount > 0 ? `, skipped ${skippedCount}` : ''}`, { type: 'success' });
    } else {
      BdApi.showToast(`No servers left (skipped ${skippedCount})`, { type: 'info' });
    }
  }

  getSettingsPanel() {
    const panel = document.createElement('div');
    panel.style.padding = '0';
    panel.style.color = '#e0e0e0';

    // mute settings section - card style
    const muteSection = document.createElement('div');
    muteSection.style.marginBottom = '20px';
    muteSection.style.padding = '20px';
    muteSection.style.backgroundColor = '#1e1f22';
    muteSection.style.borderRadius = '8px';
    muteSection.style.border = '1px solid #3f4147';

    const muteSectionTitle = document.createElement('h3');
    muteSectionTitle.textContent = 'Mute Settings';
    muteSectionTitle.style.margin = '0 0 16px 0';
    muteSectionTitle.style.fontSize = '16px';
    muteSectionTitle.style.fontWeight = '600';
    muteSectionTitle.style.color = '#ffffff';
    muteSection.appendChild(muteSectionTitle);

    const durationContainer = document.createElement('div');
    durationContainer.style.marginBottom = '15px';

    const durationLabel = document.createElement('label');
    durationLabel.textContent = 'Mute Duration:';
    durationLabel.style.display = 'block';
    durationLabel.style.marginBottom = '5px';
    durationLabel.style.fontWeight = 'bold';
    durationLabel.style.color = 'var(--header-primary)';
    durationContainer.appendChild(durationLabel);

    const durationSelect = document.createElement('select');
    durationSelect.style.width = '100%';
    durationSelect.style.padding = '10px 12px';
    durationSelect.style.backgroundColor = '#111214';
    durationSelect.style.color = '#ffffff';
    durationSelect.style.border = '2px solid #3f4147';
    durationSelect.style.borderRadius = '6px';
    durationSelect.style.fontSize = '14px';
    durationSelect.style.cursor = 'pointer';
    durationSelect.style.outline = 'none';

    const durationOptions = [
      { value: 'unmute', label: 'Unmute' },
      { value: '15', label: 'For 15 Minutes' },
      { value: '60', label: 'For 1 Hour' },
      { value: '180', label: 'For 3 Hours' },
      { value: '480', label: 'For 8 Hours' },
      { value: '1440', label: 'For 24 Hours' },
      { value: 'null', label: 'Until I turn it back on' }
    ];

    durationOptions.forEach(opt => {
      const option = document.createElement('option');
      option.value = opt.value;
      option.textContent = opt.label;
      option.style.backgroundColor = '#111214';
      option.style.color = '#ffffff';
      if ((opt.value === 'null' && this.muteSettings.muteDuration === null) ||
          (opt.value === 'unmute' && this.muteSettings.muteDuration === 'unmute') ||
          (opt.value !== 'null' && opt.value !== 'unmute' && this.muteSettings.muteDuration === parseInt(opt.value))) {
        option.selected = true;
      }
      durationSelect.appendChild(option);
    });

    durationSelect.onchange = () => {
      let duration;
      if (durationSelect.value === 'null') {
        duration = null;
      } else if (durationSelect.value === 'unmute') {
        duration = 'unmute';
      } else {
        duration = parseInt(durationSelect.value);
      }
      this.muteSettings.muteDuration = duration;
      BdApi.Data.save('FeckOff', 'muteSettings', this.muteSettings);
    };

    durationContainer.appendChild(durationSelect);
    muteSection.appendChild(durationContainer);

    const notifLevelContainer = document.createElement('div');
    notifLevelContainer.style.marginBottom = '15px';

    const notifLevelLabel = document.createElement('label');
    notifLevelLabel.textContent = 'Notification Level:';
    notifLevelLabel.style.display = 'block';
    notifLevelLabel.style.marginBottom = '5px';
    notifLevelLabel.style.fontWeight = 'bold';
    notifLevelLabel.style.color = 'var(--header-primary)';
    notifLevelContainer.appendChild(notifLevelLabel);

    const notifLevelSelect = document.createElement('select');
    notifLevelSelect.style.width = '100%';
    notifLevelSelect.style.padding = '10px 12px';
    notifLevelSelect.style.backgroundColor = '#111214';
    notifLevelSelect.style.color = '#ffffff';
    notifLevelSelect.style.border = '2px solid #3f4147';
    notifLevelSelect.style.borderRadius = '6px';
    notifLevelSelect.style.fontSize = '14px';
    notifLevelSelect.style.cursor = 'pointer';
    notifLevelSelect.style.outline = 'none';

    const notifOptions = [
      { value: '0', label: 'All Messages' },
      { value: '1', label: 'Only @mentions' },
      { value: '2', label: 'Nothing' }
    ];

    notifOptions.forEach(opt => {
      const option = document.createElement('option');
      option.value = opt.value;
      option.textContent = opt.label;
      option.style.backgroundColor = '#111214';
      option.style.color = '#ffffff';
      if (this.muteSettings.notificationLevel === parseInt(opt.value)) {
        option.selected = true;
      }
      notifLevelSelect.appendChild(option);
    });

    notifLevelSelect.onchange = () => {
      this.muteSettings.notificationLevel = parseInt(notifLevelSelect.value);
      BdApi.Data.save('FeckOff', 'muteSettings', this.muteSettings);
    };

    notifLevelContainer.appendChild(notifLevelSelect);
    muteSection.appendChild(notifLevelContainer);

    const suppressContainer = document.createElement('div');
    suppressContainer.style.marginBottom = '15px';

    const suppressLabel = document.createElement('label');
    suppressLabel.textContent = 'Additional Options:';
    suppressLabel.style.display = 'block';
    suppressLabel.style.marginBottom = '8px';
    suppressLabel.style.fontWeight = 'bold';
    suppressLabel.style.color = 'var(--header-primary)';
    suppressContainer.appendChild(suppressLabel);

    // checkbox helper w/ auto-save
    const createCheckbox = (label, checked, settingKey) => {
      const checkboxContainer = document.createElement('div');
      checkboxContainer.style.marginBottom = '8px';
      checkboxContainer.style.display = 'flex';
      checkboxContainer.style.alignItems = 'center';

      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = checked;
      checkbox.style.marginRight = '8px';

      checkbox.onchange = () => {
        this.muteSettings[settingKey] = checkbox.checked;
        BdApi.Data.save('FeckOff', 'muteSettings', this.muteSettings);
      };

      const checkboxLabel = document.createElement('label');
      checkboxLabel.textContent = label;
      checkboxLabel.style.cursor = 'pointer';
      checkboxLabel.style.color = 'white';
      checkboxLabel.onclick = () => checkbox.click();

      checkboxContainer.appendChild(checkbox);
      checkboxContainer.appendChild(checkboxLabel);

      return { container: checkboxContainer, checkbox };
    };

    const everyoneCheck = createCheckbox('Suppress @everyone and @here', this.muteSettings.suppressEveryone, 'suppressEveryone');
    suppressContainer.appendChild(everyoneCheck.container);

    const rolesCheck = createCheckbox('Suppress All Role @mentions', this.muteSettings.suppressRoles, 'suppressRoles');
    suppressContainer.appendChild(rolesCheck.container);

    const highlightsCheck = createCheckbox('Suppress Highlights', this.muteSettings.suppressHighlights, 'suppressHighlights');
    suppressContainer.appendChild(highlightsCheck.container);

    const mobilePushCheck = createCheckbox('Enable Mobile Push Notifications', this.muteSettings.mobilePush, 'mobilePush');
    suppressContainer.appendChild(mobilePushCheck.container);

    muteSection.appendChild(suppressContainer);
    panel.appendChild(muteSection);

    // server selection section - card style
    const selectionSection = document.createElement('div');
    selectionSection.style.marginTop = '0';
    selectionSection.style.padding = '20px';
    selectionSection.style.backgroundColor = '#1e1f22';
    selectionSection.style.borderRadius = '8px';
    selectionSection.style.border = '1px solid #3f4147';

    const selectionSectionTitle = document.createElement('h3');
    selectionSectionTitle.textContent = 'Server Selection';
    selectionSectionTitle.style.margin = '0 0 16px 0';
    selectionSectionTitle.style.fontSize = '16px';
    selectionSectionTitle.style.fontWeight = '600';
    selectionSectionTitle.style.color = '#ffffff';
    selectionSection.appendChild(selectionSectionTitle);

    // tab system - above server list
    let currentTab = BdApi.Data.load('FeckOff', 'currentTab') || 'all';

    const tabContainer = document.createElement('div');
    tabContainer.style.display = 'flex';
    tabContainer.style.gap = '4px';
    tabContainer.style.marginBottom = '12px';
    tabContainer.style.alignItems = 'center';

    const allServersTab = document.createElement('button');
    allServersTab.textContent = 'All';
    allServersTab.style.padding = '6px 12px';
    allServersTab.style.border = '2px solid white';
    allServersTab.style.background = 'var(--brand-experiment)';
    allServersTab.style.color = 'white';
    allServersTab.style.cursor = 'pointer';
    allServersTab.style.fontSize = '13px';
    allServersTab.style.fontWeight = '600';
    allServersTab.style.borderRadius = '3px';
    allServersTab.style.outline = '1px solid white';
    allServersTab.style.outlineOffset = '-1px';

    const listenModeTab = document.createElement('button');
    listenModeTab.textContent = 'Listen';
    listenModeTab.style.padding = '6px 12px';
    listenModeTab.style.border = '1px solid var(--background-modifier-accent)';
    listenModeTab.style.background = 'transparent';
    listenModeTab.style.color = 'var(--text-muted)';
    listenModeTab.style.cursor = 'pointer';
    listenModeTab.style.fontSize = '13px';
    listenModeTab.style.fontWeight = '500';
    listenModeTab.style.borderRadius = '3px';

    let updateSelectionCount = () => {
      // Will be redefined after badge is created
    };

    // Reset button for Listen Mode
    const resetListenButton = document.createElement('button');
    resetListenButton.textContent = '↻';
    resetListenButton.style.padding = '6px 10px';
    resetListenButton.style.fontSize = '14px';
    resetListenButton.style.fontWeight = '600';
    resetListenButton.style.color = 'white';
    resetListenButton.style.backgroundColor = '#4e5058';
    resetListenButton.style.border = '1px solid #4e5058';
    resetListenButton.style.borderRadius = '3px';
    resetListenButton.style.cursor = 'pointer';
    resetListenButton.style.display = 'none';

    // Record/Stop listening button
    const listenButton = document.createElement('button');
    listenButton.textContent = '⏺';
    listenButton.style.padding = '6px 10px';
    listenButton.style.fontSize = '14px';
    listenButton.style.border = 'none';
    listenButton.style.borderRadius = '3px';
    listenButton.style.cursor = 'pointer';
    listenButton.style.backgroundColor = '#3ba55c';
    listenButton.style.color = 'white';
    listenButton.style.marginLeft = 'auto';
    listenButton.style.display = 'none';

    const updateListenButton = () => {
      if (this.notificationMonitorActive) {
        listenButton.textContent = '⏹';
        listenButton.style.backgroundColor = '#ed4245';
      } else {
        listenButton.textContent = '⏺';
        listenButton.style.backgroundColor = '#3ba55c';
      }
    };

    tabContainer.appendChild(allServersTab);
    tabContainer.appendChild(listenModeTab);
    tabContainer.appendChild(resetListenButton);
    tabContainer.appendChild(listenButton);
    selectionSection.appendChild(tabContainer);

    // Use cached guild array immediately
    let guildArray = this.guildArrayCache || [];
    const guildStore = BdApi.Webpack.getByKeys('getGuild', 'getGuilds');

    // search and sort controls
    const controlsContainer = document.createElement('div');
    controlsContainer.style.display = 'flex';
    controlsContainer.style.gap = '10px';
    controlsContainer.style.marginBottom = '10px';

    const searchBox = document.createElement('input');
    searchBox.type = 'text';
    searchBox.placeholder = 'Search servers...';
    searchBox.style.flex = '1';
    searchBox.style.padding = '10px 12px';
    searchBox.style.backgroundColor = '#1a1b1e';
    searchBox.style.color = '#ffffff';
    searchBox.style.border = '2px solid #3f4147';
    searchBox.style.borderRadius = '6px';
    searchBox.style.fontSize = '14px';
    searchBox.style.outline = 'none';
    searchBox.style.transition = 'border-color 0.15s ease';
    searchBox.onfocus = () => searchBox.style.borderColor = '#5865f2';
    searchBox.onblur = () => searchBox.style.borderColor = '#3f4147';
    controlsContainer.appendChild(searchBox);

    const sortSelect = document.createElement('select');
    sortSelect.style.padding = '10px 12px';
    sortSelect.style.backgroundColor = '#111214';
    sortSelect.style.color = '#ffffff';
    sortSelect.style.border = '2px solid #3f4147';
    sortSelect.style.borderRadius = '6px';
    sortSelect.style.cursor = 'pointer';
    sortSelect.style.fontSize = '14px';
    sortSelect.style.outline = 'none';

    const sortOptions = [
      { value: 'alpha-asc', label: '↑ A-Z' },
      { value: 'alpha-desc', label: '↓ A-Z' },
      { value: 'date-asc', label: '↑ 📅' },
      { value: 'date-desc', label: '↓ 📅' },
      { value: 'members-desc', label: '↑ 👥' },
      { value: 'members-asc', label: '↓ 👥' }

    ];

    sortOptions.forEach(opt => {
      const option = document.createElement('option');
      option.value = opt.value;
      option.textContent = opt.label;
      option.style.backgroundColor = '#111214';
      option.style.color = '#ffffff';
      if (this.sortMode === opt.value) {
        option.selected = true;
      }
      sortSelect.appendChild(option);
    });

    sortSelect.onchange = () => {
      this.sortMode = sortSelect.value;
      BdApi.Data.save('FeckOff', 'sortMode', this.sortMode);
      renderServerList(searchBox.value, currentTab);
    };

    controlsContainer.appendChild(sortSelect);
    selectionSection.appendChild(controlsContainer);

    const serverListContainer = document.createElement('div');
    serverListContainer.style.height = '300px';
    serverListContainer.style.minHeight = '300px';
    serverListContainer.style.maxHeight = '300px';
    serverListContainer.style.overflowY = 'auto';
    serverListContainer.style.backgroundColor = '#111214';
    serverListContainer.style.padding = '12px';
    serverListContainer.style.borderRadius = '8px';
    serverListContainer.style.marginBottom = '16px';
    serverListContainer.style.border = '1px solid #3f4147';

    const sortGuilds = (guilds) => {
      const sorted = [...guilds];
      switch (this.sortMode) {
        case 'alpha-asc':
          sorted.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
          break;
        case 'alpha-desc':
          sorted.sort((a, b) => b.name.toLowerCase().localeCompare(a.name.toLowerCase()));
          break;
        case 'date-asc':
          sorted.sort((a, b) => a.joinedAt - b.joinedAt);
          break;
        case 'date-desc':
          sorted.sort((a, b) => b.joinedAt - a.joinedAt);
          break;
        case 'members-asc':
          sorted.sort((a, b) => a.memberCount - b.memberCount);
          break;
        case 'members-desc':
          sorted.sort((a, b) => b.memberCount - a.memberCount);
          break;
      }
      return sorted;
    };

    const renderServerList = (filter = '', mode = 'all') => {
      serverListContainer.innerHTML = '';
      const filterLower = filter.toLowerCase();

      let guildsToShow = [];

      if (mode === 'listen') {
        // listen mode: only show servers with message counts
        for (const guildId in this.notificationCounts) {
          const count = this.notificationCounts[guildId];
          if (count > 0) {
            const guild = guildArray.find(g => g.id === guildId);
            if (guild && guild.name.toLowerCase().includes(filterLower)) {
              guildsToShow.push({
                ...guild,
                messageCount: count
              });
            }
          }
        }

        // sort by message count (most spammy first)
        guildsToShow.sort((a, b) => {
          if (b.messageCount !== a.messageCount) return b.messageCount - a.messageCount;
          return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
        });
      } else {
        // all mode: show all servers
        const filtered = guildArray.filter(guild => guild.name.toLowerCase().includes(filterLower));
        guildsToShow = sortGuilds(filtered);
      }

      guildsToShow.forEach(guild => {
          const isSelected = this.selectedServers.includes(guild.id);

          const serverItem = document.createElement('div');
          serverItem.style.padding = '12px 16px';
          serverItem.style.marginBottom = '8px';
          serverItem.style.backgroundColor = isSelected ? 'rgba(88, 101, 242, 0.15)' : '#2b2d31';
          serverItem.style.borderRadius = '8px';
          serverItem.style.cursor = 'pointer';
          serverItem.style.display = 'flex';
          serverItem.style.justifyContent = 'space-between';
          serverItem.style.alignItems = 'center';
          serverItem.style.border = isSelected ? '2px solid #5865f2' : '2px solid transparent';
          serverItem.style.position = 'relative';
          serverItem.style.transition = 'all 0.15s ease';

          serverItem.onmouseenter = () => {
            if (isSelected) {
              serverItem.style.backgroundColor = 'rgba(88, 101, 242, 0.25)';
              serverItem.style.border = '2px solid #7289da';
            } else {
              serverItem.style.backgroundColor = '#35373c';
              serverItem.style.border = '2px solid #3f4147';
            }
          };

          serverItem.onmouseleave = () => {
            const stillSelected = this.selectedServers.includes(guild.id);
            serverItem.style.backgroundColor = stillSelected ? 'rgba(88, 101, 242, 0.15)' : '#2b2d31';
            serverItem.style.border = stillSelected ? '2px solid #5865f2' : '2px solid transparent';
          };

          // server icon + name container
          const serverInfo = document.createElement('div');
          serverInfo.style.display = 'flex';
          serverInfo.style.alignItems = 'center';
          serverInfo.style.gap = '10px';
          serverInfo.style.flex = '1';

          if (guild.iconUrl) {
            const serverIcon = document.createElement('img');
            serverIcon.src = guild.iconUrl;
            serverIcon.style.width = '32px';
            serverIcon.style.height = '32px';
            serverIcon.style.borderRadius = '50%';
            serverIcon.style.flexShrink = '0';
            serverInfo.appendChild(serverIcon);
          } else {
            // fallback for servers without icons
            const serverIconPlaceholder = document.createElement('div');
            serverIconPlaceholder.style.width = '32px';
            serverIconPlaceholder.style.height = '32px';
            serverIconPlaceholder.style.borderRadius = '50%';
            serverIconPlaceholder.style.backgroundColor = 'var(--background-modifier-accent)';
            serverIconPlaceholder.style.display = 'flex';
            serverIconPlaceholder.style.alignItems = 'center';
            serverIconPlaceholder.style.justifyContent = 'center';
            serverIconPlaceholder.style.fontSize = '14px';
            serverIconPlaceholder.style.fontWeight = 'bold';
            serverIconPlaceholder.style.color = 'var(--text-muted)';
            serverIconPlaceholder.style.flexShrink = '0';
            serverIconPlaceholder.textContent = guild.name.charAt(0).toUpperCase();
            serverInfo.appendChild(serverIconPlaceholder);
          }

          const nameContainer = document.createElement('div');
          nameContainer.style.display = 'flex';
          nameContainer.style.alignItems = 'center';
          nameContainer.style.gap = '8px';

          const serverName = document.createElement('span');
          serverName.textContent = guild.name;
          serverName.style.color = 'white';
          serverName.style.fontSize = '15px';
          serverName.style.fontWeight = '500';
          nameContainer.appendChild(serverName);

          // show message count badge in listen mode
          if (mode === 'listen' && guild.messageCount) {
            const messageBadge = document.createElement('span');
            messageBadge.textContent = guild.messageCount.toString();
            messageBadge.style.backgroundColor = 'var(--text-danger)';
            messageBadge.style.color = 'white';
            messageBadge.style.fontSize = '11px';
            messageBadge.style.fontWeight = 'bold';
            messageBadge.style.padding = '2px 6px';
            messageBadge.style.borderRadius = '10px';
            nameContainer.appendChild(messageBadge);
          }

          serverInfo.appendChild(nameContainer);

          const checkmark = document.createElement('div');
          checkmark.style.width = '22px';
          checkmark.style.height = '22px';
          checkmark.style.borderRadius = '6px';
          checkmark.style.display = 'flex';
          checkmark.style.alignItems = 'center';
          checkmark.style.justifyContent = 'center';
          checkmark.style.fontSize = '14px';
          checkmark.style.fontWeight = 'bold';
          checkmark.style.flexShrink = '0';
          checkmark.style.transition = 'all 0.15s ease';

          if (isSelected) {
            checkmark.style.backgroundColor = '#5865f2';
            checkmark.style.border = '2px solid #5865f2';
            checkmark.style.color = 'white';
            checkmark.textContent = '✓';
          } else {
            checkmark.style.backgroundColor = 'transparent';
            checkmark.style.border = '2px solid #4e5058';
            checkmark.textContent = '';
          }

          serverItem.appendChild(serverInfo);
          serverItem.appendChild(checkmark);

          // Click handler - must be after checkmark is created
          serverItem.onclick = () => {
            const wasSelected = this.selectedServers.includes(guild.id);

            if (wasSelected) {
              this.selectedServers = this.selectedServers.filter(id => id !== guild.id);
            } else {
              this.selectedServers.push(guild.id);
            }

            const nowSelected = !wasSelected;

            // Update visual state immediately
            if (nowSelected) {
              serverItem.style.backgroundColor = 'rgba(88, 101, 242, 0.15)';
              serverItem.style.border = '2px solid #5865f2';
              checkmark.style.backgroundColor = '#5865f2';
              checkmark.style.border = '2px solid #5865f2';
              checkmark.style.color = 'white';
              checkmark.textContent = '✓';
            } else {
              serverItem.style.backgroundColor = '#2b2d31';
              serverItem.style.border = '2px solid transparent';
              checkmark.style.backgroundColor = 'transparent';
              checkmark.style.border = '2px solid #4e5058';
              checkmark.textContent = '';
            }

            updateSelectionCount();
            BdApi.Data.save('FeckOff', 'selectedServers', this.selectedServers);
          };

          serverListContainer.appendChild(serverItem);
        });

      if (serverListContainer.children.length === 0) {
        const noResults = document.createElement('div');
        noResults.textContent = 'No servers found';
        noResults.style.textAlign = 'center';
        noResults.style.padding = '20px';
        noResults.style.color = 'var(--text-muted)';
        serverListContainer.appendChild(noResults);
      }
    };

    searchBox.oninput = () => renderServerList(searchBox.value, currentTab);

    // Tab click handlers
    allServersTab.onclick = () => {
      currentTab = 'all';
      BdApi.Data.save('FeckOff', 'currentTab', 'all');
      allServersTab.style.border = '2px solid white';
      allServersTab.style.background = 'var(--brand-experiment)';
      allServersTab.style.color = 'white';
      allServersTab.style.fontWeight = '600';
      listenModeTab.style.border = '1px solid var(--background-modifier-accent)';
      listenModeTab.style.background = 'transparent';
      listenModeTab.style.color = 'var(--text-muted)';
      listenModeTab.style.fontWeight = '500';
      resetListenButton.style.display = 'none';
      listenButton.style.display = 'none';
      sortSelect.style.display = 'block';
      requestAnimationFrame(() => renderServerList(searchBox.value, 'all'));
    };

    listenModeTab.onclick = () => {
      currentTab = 'listen';
      BdApi.Data.save('FeckOff', 'currentTab', 'listen');
      listenModeTab.style.border = '2px solid white';
      listenModeTab.style.background = 'var(--brand-experiment)';
      listenModeTab.style.color = 'white';
      listenModeTab.style.fontWeight = '600';
      allServersTab.style.border = '1px solid var(--background-modifier-accent)';
      allServersTab.style.background = 'transparent';
      allServersTab.style.color = 'var(--text-muted)';
      allServersTab.style.fontWeight = '500';
      resetListenButton.style.display = 'block';
      listenButton.style.display = 'block';
      sortSelect.style.display = 'none';
      requestAnimationFrame(() => renderServerList(searchBox.value, 'listen'));
    };

    // Set initial tab state
    if (currentTab === 'listen') {
      listenModeTab.style.border = '2px solid white';
      listenModeTab.style.background = 'var(--brand-experiment)';
      listenModeTab.style.color = 'white';
      listenModeTab.style.fontWeight = '600';
      allServersTab.style.border = '1px solid var(--background-modifier-accent)';
      allServersTab.style.background = 'transparent';
      allServersTab.style.color = 'var(--text-muted)';
      allServersTab.style.fontWeight = '500';
      resetListenButton.style.display = 'block';
      listenButton.style.display = 'block';
      sortSelect.style.display = 'none';
    } else {
      sortSelect.style.display = 'block';
    }

    // Reset button handler
    resetListenButton.onclick = () => {
      this.resetNotificationCounts();
      renderServerList(searchBox.value, 'listen');
    };

    // Listen button handler
    listenButton.onclick = () => {
      if (this.notificationMonitorActive) {
        this.stopNotificationMonitoring();
        updateListenButton();
      } else {
        this.startNotificationMonitoring(() => {
          if (currentTab === 'listen') {
            renderServerList(searchBox.value, 'listen');
          }
        });
        updateListenButton();
      }
    };

    renderServerList('', currentTab);

    // Async refresh guild data in background
    if (!this.guildArrayCache) {
      this.buildGuildArray().then(freshArray => {
        guildArray = freshArray;
        renderServerList(searchBox.value, currentTab);
      });
    }

    // wrap server list in a container for overlay positioning
    const serverListWrapper = document.createElement('div');
    serverListWrapper.style.position = 'relative';
    serverListWrapper.appendChild(serverListContainer);

    // Floating selection count badge - positioned to avoid scrollbar
    const selectionBadge = document.createElement('div');
    selectionBadge.style.position = 'absolute';
    selectionBadge.style.top = '12px';
    selectionBadge.style.right = '24px';
    selectionBadge.style.backgroundColor = '#5865f2';
    selectionBadge.style.color = 'white';
    selectionBadge.style.fontSize = '13px';
    selectionBadge.style.fontWeight = '600';
    selectionBadge.style.padding = '4px 10px';
    selectionBadge.style.borderRadius = '12px';
    selectionBadge.style.display = 'none';
    selectionBadge.style.zIndex = '10';
    selectionBadge.style.pointerEvents = 'none';
    selectionBadge.style.boxShadow = '0 2px 8px rgba(0,0,0,0.3)';
    serverListWrapper.appendChild(selectionBadge);

    // Update selection count function
    updateSelectionCount = () => {
      const count = this.selectedServers.length;
      if (count === 0) {
        selectionBadge.style.display = 'none';
      } else {
        selectionBadge.textContent = count.toString();
        selectionBadge.style.display = 'block';
      }
    };
    updateSelectionCount();

    // progress overlay that covers entire server list
    const progressOverlay = document.createElement('div');
    progressOverlay.style.position = 'absolute';
    progressOverlay.style.top = '0';
    progressOverlay.style.left = '0';
    progressOverlay.style.right = '0';
    progressOverlay.style.bottom = '0';
    progressOverlay.style.backgroundColor = 'rgba(0, 0, 0, 0.85)';
    progressOverlay.style.display = 'none';
    progressOverlay.style.flexDirection = 'column';
    progressOverlay.style.alignItems = 'center';
    progressOverlay.style.justifyContent = 'center';
    progressOverlay.style.borderRadius = '3px';
    progressOverlay.style.padding = '40px';
    progressOverlay.style.zIndex = '1000';

    const progressText = document.createElement('div');
    progressText.style.marginBottom = '20px';
    progressText.style.color = 'white';
    progressText.style.fontSize = '16px';
    progressText.style.fontWeight = 'bold';
    progressText.style.textAlign = 'center';
    progressText.textContent = 'Processing...';
    progressOverlay.appendChild(progressText);

    const progressBarBg = document.createElement('div');
    progressBarBg.style.width = '100%';
    progressBarBg.style.maxWidth = '400px';
    progressBarBg.style.height = '32px';
    progressBarBg.style.backgroundColor = 'var(--background-tertiary)';
    progressBarBg.style.borderRadius = '6px';
    progressBarBg.style.overflow = 'hidden';
    progressBarBg.style.position = 'relative';
    progressBarBg.style.border = '1px solid var(--background-modifier-accent)';

    const progressBarFill = document.createElement('div');
    progressBarFill.style.height = '100%';
    progressBarFill.style.width = '0%';
    progressBarFill.style.backgroundColor = 'var(--brand-experiment)';
    progressBarBg.appendChild(progressBarFill);

    const progressPercent = document.createElement('div');
    progressPercent.style.position = 'absolute';
    progressPercent.style.top = '50%';
    progressPercent.style.left = '50%';
    progressPercent.style.transform = 'translate(-50%, -50%)';
    progressPercent.style.color = 'white';
    progressPercent.style.fontSize = '14px';
    progressPercent.style.fontWeight = 'bold';
    progressPercent.style.textShadow = '0 1px 3px rgba(0,0,0,0.8)';
    progressPercent.textContent = '0%';
    progressBarBg.appendChild(progressPercent);

    progressOverlay.appendChild(progressBarBg);

    const cancelButton = document.createElement('button');
    cancelButton.textContent = 'Cancel';
    cancelButton.className = 'bd-button bd-button-outlined';
    cancelButton.style.marginTop = '20px';
    cancelButton.style.padding = '8px 24px';
    cancelButton.style.backgroundColor = '#ed4245';
    cancelButton.style.color = 'white';
    cancelButton.style.border = 'none';
    cancelButton.style.display = 'none';
    cancelButton.onclick = () => {
      this.cancelLeaveOperation = true;
      cancelButton.textContent = 'Cancelling...';
      cancelButton.style.opacity = '0.5';
      cancelButton.disabled = true;
    };
    progressOverlay.appendChild(cancelButton);

    const closeButton = document.createElement('button');
    closeButton.textContent = 'Close';
    closeButton.className = 'bd-button bd-button-filled';
    closeButton.style.marginTop = '20px';
    closeButton.style.padding = '8px 24px';
    closeButton.style.backgroundColor = '#5865f2';
    closeButton.style.color = 'white';
    closeButton.style.border = 'none';
    closeButton.style.display = 'none';
    closeButton.onclick = () => {
      progressOverlay.style.display = 'none';
    };
    progressOverlay.appendChild(closeButton);

    serverListWrapper.appendChild(progressOverlay);
    selectionSection.appendChild(serverListWrapper);

    const buttonContainer = document.createElement('div');
    buttonContainer.style.marginTop = '15px';
    buttonContainer.style.display = 'flex';
    buttonContainer.style.gap = '10px';

    const selectAllButton = document.createElement('button');
    selectAllButton.textContent = 'All';
    selectAllButton.className = 'bd-button bd-button-outlined';
    selectAllButton.style.padding = '8px 16px';
    selectAllButton.style.color = 'white';
    selectAllButton.style.backgroundColor = '#4e5058';
    selectAllButton.style.border = '1px solid #4e5058';
    selectAllButton.onclick = () => {
      if (currentTab === 'listen') {
        // select all servers in listen mode
        this.selectedServers = Object.keys(this.notificationCounts).filter(id => this.notificationCounts[id] > 0);
      } else {
        // select all servers in all mode
        this.selectedServers = guildArray.map(g => g.id);
      }
      BdApi.Data.save('FeckOff', 'selectedServers', this.selectedServers);
      updateSelectionCount();
      renderServerList(searchBox.value, currentTab);
    };
    buttonContainer.appendChild(selectAllButton);

    const clearAllButton = document.createElement('button');
    clearAllButton.textContent = 'None';
    clearAllButton.className = 'bd-button bd-button-outlined';
    clearAllButton.style.padding = '8px 16px';
    clearAllButton.style.color = 'white';
    clearAllButton.style.backgroundColor = '#4e5058';
    clearAllButton.style.border = '1px solid #4e5058';
    clearAllButton.onclick = () => {
      this.selectedServers = [];
      BdApi.Data.save('FeckOff', 'selectedServers', this.selectedServers);
      updateSelectionCount();
      renderServerList(searchBox.value, currentTab);
    };
    buttonContainer.appendChild(clearAllButton);

    const invertButton = document.createElement('button');
    invertButton.textContent = 'Invert';
    invertButton.className = 'bd-button bd-button-outlined';
    invertButton.style.padding = '8px 16px';
    invertButton.style.color = 'white';
    invertButton.style.backgroundColor = '#4e5058';
    invertButton.style.border = '1px solid #4e5058';
    invertButton.onclick = () => {
      let allGuildIds;
      if (currentTab === 'listen') {
        allGuildIds = Object.keys(this.notificationCounts).filter(id => this.notificationCounts[id] > 0);
      } else {
        allGuildIds = guildArray.map(g => g.id);
      }
      this.selectedServers = allGuildIds.filter(id => !this.selectedServers.includes(id));
      BdApi.Data.save('FeckOff', 'selectedServers', this.selectedServers);
      updateSelectionCount();
      renderServerList(searchBox.value, currentTab);
    };
    buttonContainer.appendChild(invertButton);

    // Apply Mute button
    const applyButton = document.createElement('button');
    applyButton.textContent = 'Apply';
    applyButton.className = 'bd-button bd-button-filled';
    applyButton.style.padding = '8px 16px';
    applyButton.style.backgroundColor = '#5865f2';
    applyButton.style.color = 'white';
    applyButton.style.border = 'none';
    applyButton.onclick = async () => {
      const isUnmute = this.muteSettings.muteDuration === 'unmute';

      // disable all buttons
      selectAllButton.disabled = true;
      clearAllButton.disabled = true;
      invertButton.disabled = true;
      applyButton.disabled = true;
      selectAllButton.style.opacity = '0.5';
      clearAllButton.style.opacity = '0.5';
      invertButton.style.opacity = '0.5';
      applyButton.style.opacity = '0.5';

      // show progress overlay
      progressOverlay.style.display = 'flex';
      progressBarFill.style.width = '0%';
      progressPercent.textContent = '0%';
      progressText.textContent = isUnmute ? 'Unmuting servers...' : 'Muting servers...';
      progressBarFill.style.backgroundColor = 'var(--brand-experiment)';
      closeButton.style.display = 'none';

      // Scroll server list into view
      serverListWrapper.scrollIntoView({ behavior: 'smooth', block: 'center' });

      await this.autoMuteServers((processed, total, status) => {
        const percent = Math.round((processed / total) * 100);
        progressBarFill.style.width = percent + '%';
        progressPercent.textContent = `${percent}%`;
        progressText.textContent = status === 'complete'
          ? (isUnmute ? `✓ Unmuted ${processed} server(s)` : `✓ Muted ${processed} server(s)`)
          : (isUnmute ? `Unmuting servers... ${processed}/${total}` : `Muting servers... ${processed}/${total}`);

        if (status === 'complete') {
          progressBarFill.style.backgroundColor = '#3ba55c';
          closeButton.style.display = 'block';
        }
      });

      // re-enable all buttons
      selectAllButton.disabled = false;
      clearAllButton.disabled = false;
      invertButton.disabled = false;
      applyButton.disabled = false;
      selectAllButton.style.opacity = '1';
      clearAllButton.style.opacity = '1';
      invertButton.style.opacity = '1';
      applyButton.style.opacity = '1';
    };
    buttonContainer.appendChild(applyButton);

    // Leave Server button
    const leaveServerButton = document.createElement('button');
    leaveServerButton.textContent = 'Leave';
    leaveServerButton.className = 'bd-button bd-button-filled';
    leaveServerButton.style.padding = '8px 16px';
    leaveServerButton.style.backgroundColor = '#ed4245';
    leaveServerButton.style.color = 'white';
    leaveServerButton.style.border = 'none';
    leaveServerButton.style.marginLeft = 'auto'; // push to right
    leaveServerButton.onclick = async () => {
      if (this.selectedServers.length === 0) {
        BdApi.showToast('No servers selected', { type: 'error' });
        return;
      }

      const count = this.selectedServers.length;

      // Simple Yes/No for 1-2 servers
      if (count <= 2) {
        const confirmModal = document.createElement('div');
        confirmModal.style.position = 'fixed';
        confirmModal.style.top = '0';
        confirmModal.style.left = '0';
        confirmModal.style.width = '100%';
        confirmModal.style.height = '100%';
        confirmModal.style.backgroundColor = 'rgba(0, 0, 0, 0.85)';
        confirmModal.style.display = 'flex';
        confirmModal.style.alignItems = 'center';
        confirmModal.style.justifyContent = 'center';
        confirmModal.style.zIndex = '10000';

        const confirmBox = document.createElement('div');
        confirmBox.style.backgroundColor = 'var(--background-floating)';
        confirmBox.style.padding = '20px';
        confirmBox.style.borderRadius = '8px';
        confirmBox.style.maxWidth = '400px';
        confirmBox.style.width = '90%';

        const warningText = document.createElement('p');
        warningText.textContent = `Are you sure you want to leave ${count} servers?`;
        warningText.style.color = 'white';
        warningText.style.marginBottom = '20px';
        warningText.style.fontSize = '16px';
        warningText.style.textAlign = 'center';
        confirmBox.appendChild(warningText);

        const checkboxContainer = document.createElement('div');
        checkboxContainer.style.display = 'flex';
        checkboxContainer.style.alignItems = 'center';
        checkboxContainer.style.justifyContent = 'center';
        checkboxContainer.style.marginBottom = '20px';

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.style.marginRight = '8px';
        checkbox.style.cursor = 'pointer';
        checkboxContainer.appendChild(checkbox);

        const checkboxLabel = document.createElement('label');
        checkboxLabel.textContent = 'I understand that I cannot undo this.';
        checkboxLabel.style.color = 'white';
        checkboxLabel.style.fontSize = '14px';
        checkboxLabel.style.cursor = 'pointer';
        checkboxLabel.onclick = () => checkbox.click();
        checkboxContainer.appendChild(checkboxLabel);

        confirmBox.appendChild(checkboxContainer);

        const buttonContainer = document.createElement('div');
        buttonContainer.style.display = 'flex';
        buttonContainer.style.gap = '10px';
        buttonContainer.style.justifyContent = 'center';

        const noBtn = document.createElement('button');
        noBtn.textContent = 'No';
        noBtn.style.padding = '8px 24px';
        noBtn.style.backgroundColor = '#4e5058';
        noBtn.style.color = 'white';
        noBtn.style.border = 'none';
        noBtn.style.borderRadius = '4px';
        noBtn.style.cursor = 'pointer';
        noBtn.style.fontSize = '14px';
        noBtn.onclick = () => document.body.removeChild(confirmModal);
        buttonContainer.appendChild(noBtn);

        const yesBtn = document.createElement('button');
        yesBtn.textContent = 'Yes';
        yesBtn.style.padding = '8px 24px';
        yesBtn.style.backgroundColor = '#ed4245';
        yesBtn.style.color = 'white';
        yesBtn.style.border = 'none';
        yesBtn.style.borderRadius = '4px';
        yesBtn.style.cursor = 'not-allowed';
        yesBtn.style.fontSize = '14px';
        yesBtn.style.opacity = '0.5';
        yesBtn.disabled = true;

        checkbox.onchange = () => {
          if (checkbox.checked) {
            yesBtn.disabled = false;
            yesBtn.style.cursor = 'pointer';
            yesBtn.style.opacity = '1';
          } else {
            yesBtn.disabled = true;
            yesBtn.style.cursor = 'not-allowed';
            yesBtn.style.opacity = '0.5';
          }
        };

        yesBtn.onclick = async () => {
          if (!checkbox.checked) return;

          document.body.removeChild(confirmModal);

          // Show progress overlay
          progressOverlay.style.display = 'flex';
          progressBarFill.style.width = '0%';
          progressPercent.textContent = '0%';
          progressText.textContent = 'Preparing to leave servers...';
          progressBarFill.style.backgroundColor = 'var(--brand-experiment)';
          cancelButton.style.display = 'block';
          cancelButton.textContent = 'Cancel';
          cancelButton.style.opacity = '1';
          cancelButton.disabled = false;
          closeButton.style.display = 'none';

          // Scroll server list into view
          serverListWrapper.scrollIntoView({ behavior: 'smooth', block: 'center' });

          const serversToLeave = [...this.selectedServers];
          await this.leaveSelectedServers(serversToLeave, (left, total, status, waitSeconds, serverName) => {
            const percent = Math.round((left / total) * 100);
            progressBarFill.style.width = percent + '%';
            progressPercent.textContent = `${percent}%`;

            if (status === 'complete') {
              progressText.textContent = `✓ Left ${left} server(s)`;
              progressBarFill.style.backgroundColor = '#3ba55c';
              cancelButton.style.display = 'none';
              closeButton.style.display = 'block';
            } else if (status === 'cancelled') {
              progressText.textContent = `✖ Cancelled - Left ${left}/${total} servers`;
              progressBarFill.style.backgroundColor = '#ed4245';
              cancelButton.style.display = 'none';
              closeButton.style.display = 'block';
            } else if (status === 'skipped-owned') {
              progressText.textContent = `Left ${left}/${total} servers\n\n❌ Can't leave "${serverName}" - you are the owner`;
              progressText.style.color = '#ed4245';
              setTimeout(() => {
                progressText.style.color = 'white';
              }, 2000);
            } else if (status === 'safety') {
              progressText.textContent = `Left ${left}/${total} servers\n\nLeaving "${serverName}" in ${waitSeconds} seconds...`;
            } else if (status === 'leaving') {
              progressText.textContent = `Left ${left}/${total} servers\n\nLeaving "${serverName}"...`;
            } else if (status === 'waiting') {
              progressText.textContent = `Left ${left}/${total} servers\n\nLeaving "${serverName}" in ${waitSeconds} seconds...`;
            } else if (status === 'rate-limited') {
              progressText.textContent = `Left ${left}/${total} servers\n\nRate limited! Retrying "${serverName}" in ${waitSeconds} seconds...`;
            } else {
              progressText.textContent = `Leaving servers... ${left}/${total}`;
            }
          });

          await this.buildGuildArray();
          guildArray = this.guildArrayCache;

          this.selectedServers = [];
          BdApi.Data.save('FeckOff', 'selectedServers', this.selectedServers);
          updateSelectionCount();
          renderServerList(searchBox.value, currentTab);
        };
        buttonContainer.appendChild(yesBtn);

        confirmBox.appendChild(buttonContainer);
        confirmModal.appendChild(confirmBox);
        document.body.appendChild(confirmModal);
        return;
      }

      // Typed confirmation for 3+ servers
      const requiredText = `Yes I want to leave ${count} servers`;

      // Create confirmation modal
      const confirmModal = document.createElement('div');
      confirmModal.style.position = 'fixed';
      confirmModal.style.top = '0';
      confirmModal.style.left = '0';
      confirmModal.style.width = '100%';
      confirmModal.style.height = '100%';
      confirmModal.style.backgroundColor = 'rgba(0, 0, 0, 0.85)';
      confirmModal.style.display = 'flex';
      confirmModal.style.alignItems = 'center';
      confirmModal.style.justifyContent = 'center';
      confirmModal.style.zIndex = '10000';
      confirmModal.style.pointerEvents = 'none';

      const confirmBox = document.createElement('div');
      confirmBox.style.backgroundColor = '#313338';
      confirmBox.style.padding = '20px';
      confirmBox.style.borderRadius = '8px';
      confirmBox.style.maxWidth = '500px';
      confirmBox.style.width = '90%';
      confirmBox.style.pointerEvents = 'auto';

      const warningTitle = document.createElement('h2');
      warningTitle.textContent = '⚠ WARNING ⚠';
      warningTitle.style.color = '#ed4245';
      warningTitle.style.marginTop = '0';
      warningTitle.style.textAlign = 'center';
      warningTitle.style.marginBottom = '15px';
      confirmBox.appendChild(warningTitle);

      const warningText = document.createElement('p');
      warningText.textContent = `You are about to LEAVE ${count} server(s). This action CANNOT be undone!`;
      warningText.style.color = 'var(--header-primary)';
      warningText.style.marginBottom = '15px';
      warningText.style.fontSize = '16px';
      confirmBox.appendChild(warningText);

      const instructionText = document.createElement('p');
      instructionText.textContent = `Type the following to confirm:`;
      instructionText.style.color = 'var(--header-secondary)';
      instructionText.style.marginBottom = '8px';
      instructionText.style.fontSize = '14px';
      confirmBox.appendChild(instructionText);

      const requiredTextDisplay = document.createElement('div');
      requiredTextDisplay.textContent = requiredText;
      requiredTextDisplay.style.cssText = `
        color: #ffffff !important;
        font-weight: bold;
        margin-bottom: 15px;
        font-size: 18px;
        padding: 14px;
        background-color: #1a1a1a !important;
        border-radius: 4px;
        border: 3px solid #ed4245 !important;
        font-family: monospace;
        text-align: center;
        user-select: text;
        -webkit-user-select: text;
      `;
      confirmBox.appendChild(requiredTextDisplay);

      const inputBox = document.createElement('div');
      inputBox.contentEditable = 'true';
      inputBox.setAttribute('role', 'textbox');
      inputBox.setAttribute('aria-label', 'Confirmation text');
      inputBox.spellcheck = false;
      inputBox.style.cssText = `
        width: 100%;
        padding: 12px;
        background-color: #1e1f22 !important;
        color: #ffffff !important;
        border: 3px solid #5865f2 !important;
        border-radius: 4px;
        font-size: 16px;
        margin-bottom: 15px;
        box-sizing: border-box;
        font-family: monospace;
        outline: none;
        pointer-events: auto !important;
        user-select: text !important;
        -webkit-user-select: text !important;
        cursor: text !important;
        z-index: 10001;
        position: relative;
        min-height: 20px;
        white-space: pre-wrap;
        caret-color: #ffffff;
      `;

      // Add placeholder behavior
      if (!inputBox.textContent) {
        inputBox.textContent = '';
        inputBox.setAttribute('data-placeholder', 'Type here...');
        inputBox.style.setProperty('--placeholder-color', '#72767d');
      }

      const placeholderStyle = document.createElement('style');
      placeholderStyle.textContent = `
        [contenteditable][data-placeholder]:empty:before {
          content: attr(data-placeholder);
          color: var(--placeholder-color, #72767d);
          pointer-events: none;
        }
      `;
      document.head.appendChild(placeholderStyle);

      // Track the input value - MANUALLY capture keyboard because Discord blocks everything
      let inputValue = '';

      // Declare confirmBtn early so the keyboard handler can reference it
      let confirmBtn;

      inputBox.addEventListener('mousedown', (e) => {
        e.stopPropagation();
      }, true);
      inputBox.addEventListener('click', (e) => {
        e.stopPropagation();
        inputBox.focus();
      }, true);

      // NUCLEAR OPTION: Capture ALL keyboard at document level and manually build string
      const handleGlobalKeydown = (e) => {
        // Stop event from reaching Discord or anything else
        e.stopPropagation();
        e.stopImmediatePropagation();
        e.preventDefault();

        if (e.key === 'Escape') {
          document.removeEventListener('keydown', handleGlobalKeydown, true);
          // Re-enable plugin's keyboard handlers
          window.addEventListener('keydown', this.handleKeyDown);
          window.addEventListener('keydown', this.handleSettingsShortcut);
          document.body.removeChild(confirmModal);
          return;
        }

        if (e.key === 'Enter') {
          // Trigger the confirm button
          confirmBtn.click();
          return;
        }

        if (e.key === 'Backspace') {
          inputValue = inputValue.slice(0, -1);
          inputBox.textContent = inputValue;
          return;
        }

        if (e.key === ' ') {
          inputValue += ' ';
          inputBox.textContent = inputValue;
          return;
        }

        if (e.key.length === 1) {
          inputValue += e.key;
          inputBox.textContent = inputValue;
          return;
        }
      };

      // DISABLE the plugin's other keyboard handlers while modal is open
      window.removeEventListener('keydown', this.handleKeyDown);
      window.removeEventListener('keydown', this.handleSettingsShortcut);

      // Add BEFORE everything else with capture phase
      document.addEventListener('keydown', handleGlobalKeydown, true);

      // Helper to get the text value
      inputBox.getValue = () => inputValue;

      confirmBox.appendChild(inputBox);

      const modalButtonContainer = document.createElement('div');
      modalButtonContainer.style.display = 'flex';
      modalButtonContainer.style.gap = '10px';
      modalButtonContainer.style.justifyContent = 'flex-end';

      const cancelBtn = document.createElement('button');
      cancelBtn.textContent = 'Cancel';
      cancelBtn.style.padding = '8px 16px';
      cancelBtn.style.backgroundColor = '#4e5058';
      cancelBtn.style.color = 'white';
      cancelBtn.style.border = 'none';
      cancelBtn.style.borderRadius = '4px';
      cancelBtn.style.cursor = 'pointer';
      cancelBtn.style.pointerEvents = 'auto';
      cancelBtn.onclick = () => {
        document.removeEventListener('keydown', handleGlobalKeydown, true);
        // Re-enable plugin's keyboard handlers
        window.addEventListener('keydown', this.handleKeyDown);
        window.addEventListener('keydown', this.handleSettingsShortcut);
        document.body.removeChild(confirmModal);
      };
      modalButtonContainer.appendChild(cancelBtn);

      confirmBtn = document.createElement('button');
      confirmBtn.textContent = 'Leave Servers';
      confirmBtn.style.padding = '8px 16px';
      confirmBtn.style.backgroundColor = '#ed4245';
      confirmBtn.style.color = 'white';
      confirmBtn.style.border = 'none';
      confirmBtn.style.borderRadius = '4px';
      confirmBtn.style.cursor = 'pointer';
      confirmBtn.style.pointerEvents = 'auto';
      confirmBtn.onclick = async () => {
        const userInput = inputBox.getValue();
        const normalized = userInput.toLowerCase().replace(/[^a-z0-9\s]/g, '').trim();
        const expectedNormalized = requiredText.toLowerCase().replace(/[^a-z0-9\s]/g, '').trim();

        if (normalized !== expectedNormalized) {
          BdApi.showToast('Confirmation text did not match. Cancelled.', { type: 'error' });
          document.removeEventListener('keydown', handleGlobalKeydown, true);
          // Re-enable plugin's keyboard handlers
          window.addEventListener('keydown', this.handleKeyDown);
          window.addEventListener('keydown', this.handleSettingsShortcut);
          document.body.removeChild(confirmModal);
          return;
        }

        document.removeEventListener('keydown', handleGlobalKeydown, true);
        // Re-enable plugin's keyboard handlers
        window.addEventListener('keydown', this.handleKeyDown);
        window.addEventListener('keydown', this.handleSettingsShortcut);
        document.body.removeChild(confirmModal);

        // Show progress overlay
        progressOverlay.style.display = 'flex';
        progressBarFill.style.width = '0%';
        progressPercent.textContent = '0%';
        progressText.textContent = 'Preparing to leave servers...';
        progressBarFill.style.backgroundColor = 'var(--brand-experiment)';
        cancelButton.style.display = 'block';
        cancelButton.textContent = 'Cancel';
        cancelButton.style.opacity = '1';
        cancelButton.disabled = false;
        closeButton.style.display = 'none';

        // Scroll server list into view
        serverListWrapper.scrollIntoView({ behavior: 'smooth', block: 'center' });

        const serversToLeave = [...this.selectedServers];
        await this.leaveSelectedServers(serversToLeave, (left, total, status, waitSeconds, serverName) => {
          const percent = Math.round((left / total) * 100);
          progressBarFill.style.width = percent + '%';
          progressPercent.textContent = `${percent}%`;

          if (status === 'complete') {
            progressText.textContent = `✓ Left ${left} server(s)`;
            progressBarFill.style.backgroundColor = '#3ba55c';
            cancelButton.style.display = 'none';
            closeButton.style.display = 'block';
          } else if (status === 'cancelled') {
            progressText.textContent = `✖ Cancelled - Left ${left}/${total} servers`;
            progressBarFill.style.backgroundColor = '#ed4245';
            cancelButton.style.display = 'none';
            closeButton.style.display = 'block';
          } else if (status === 'skipped-owned') {
            progressText.textContent = `Left ${left}/${total} servers\n\n❌ Can't leave "${serverName}" - you are the owner`;
            progressText.style.color = '#ed4245';
            setTimeout(() => {
              progressText.style.color = 'white';
            }, 2000);
          } else if (status === 'safety') {
            progressText.textContent = `Left ${left}/${total} servers\n\nLeaving "${serverName}" in ${waitSeconds} seconds...`;
          } else if (status === 'leaving') {
            progressText.textContent = `Left ${left}/${total} servers\n\nLeaving "${serverName}"...`;
          } else if (status === 'waiting') {
            progressText.textContent = `Left ${left}/${total} servers\n\nLeaving "${serverName}" in ${waitSeconds} seconds...`;
          } else if (status === 'rate-limited') {
            progressText.textContent = `Left ${left}/${total} servers\n\nRate limited! Retrying "${serverName}" in ${waitSeconds} seconds...`;
          } else {
            progressText.textContent = `Leaving servers... ${left}/${total}`;
          }
        });

        // Rebuild guild array cache to remove left servers
        await this.buildGuildArray();
        guildArray = this.guildArrayCache;

        // Clear selection and update UI
        this.selectedServers = [];
        BdApi.Data.save('FeckOff', 'selectedServers', this.selectedServers);
        updateSelectionCount();
        renderServerList(searchBox.value, currentTab);
      };
      modalButtonContainer.appendChild(confirmBtn);

      confirmBox.appendChild(modalButtonContainer);

      // Click on the box area should focus the input
      confirmBox.addEventListener('click', (e) => {
        if (e.target === confirmBox || e.target === requiredTextDisplay) {
          inputBox.focus();
        }
      });

      confirmModal.appendChild(confirmBox);
      document.body.appendChild(confirmModal);

      // Focus the contenteditable div
      setTimeout(() => {
        inputBox.focus();
      }, 100);
    };
    buttonContainer.appendChild(leaveServerButton);

    selectionSection.appendChild(buttonContainer);
    panel.appendChild(selectionSection);

    // Keyboard shortcut section at the bottom
    const shortcutSection = document.createElement('div');
    shortcutSection.style.marginTop = '25px';
    shortcutSection.style.paddingTop = '20px';
    shortcutSection.style.borderTop = '1px solid var(--background-modifier-accent)';

    const shortcutTitle = document.createElement('h3');
    shortcutTitle.textContent = 'Keyboard Shortcuts';
    shortcutTitle.style.margin = '0 0 15px 0';
    shortcutTitle.style.color = 'var(--header-primary)';
    shortcutTitle.style.fontSize = '16px';
    shortcutTitle.style.fontWeight = '600';
    shortcutSection.appendChild(shortcutTitle);

    const shortcutDesc = document.createElement('p');
    shortcutDesc.textContent = 'Configure keyboard shortcuts for quick access to FeckOff features.';
    shortcutDesc.style.marginBottom = '15px';
    shortcutDesc.style.color = 'var(--text-muted)';
    shortcutDesc.style.fontSize = '13px';
    shortcutSection.appendChild(shortcutDesc);

    // Settings shortcut
    const settingsShortcutContainer = document.createElement('div');
    settingsShortcutContainer.style.marginBottom = '15px';

    const settingsShortcutLabel = document.createElement('label');
    settingsShortcutLabel.textContent = 'Open Settings:';
    settingsShortcutLabel.style.display = 'block';
    settingsShortcutLabel.style.marginBottom = '8px';
    settingsShortcutLabel.style.fontWeight = 'bold';
    settingsShortcutLabel.style.color = 'var(--header-primary)';
    settingsShortcutContainer.appendChild(settingsShortcutLabel);

    const formatKeybind = (shortcut) => {
      // Convert code to readable format
      const keyMap = {
        'KeyF': 'F', 'F2': 'F2', 'F4': 'F4', 'F8': 'F8', 'F9': 'F9',
        'F10': 'F10', 'F11': 'F11', 'F12': 'F12'
      };
      const key = keyMap[shortcut.key] || shortcut.key.replace('Key', '');

      // Build modifier string
      const modifiers = [];
      if (shortcut.ctrl) modifiers.push('Ctrl');
      if (shortcut.alt) modifiers.push('Alt');
      if (shortcut.shift) modifiers.push('Shift');

      if (modifiers.length === 0) {
        return key;
      }
      return `${modifiers.join('+')}+${key}`;
    };

    const shortcutButton = document.createElement('button');
    shortcutButton.textContent = formatKeybind(this.settingsShortcut);
    shortcutButton.style.padding = '10px 16px';
    shortcutButton.style.backgroundColor = 'var(--background-secondary-alt)';
    shortcutButton.style.color = 'white';
    shortcutButton.style.border = '1px solid var(--background-tertiary)';
    shortcutButton.style.borderRadius = '4px';
    shortcutButton.style.cursor = 'pointer';
    shortcutButton.style.fontSize = '14px';
    shortcutButton.style.fontWeight = '500';
    shortcutButton.style.minWidth = '150px';

    let isRecording = false;

    shortcutButton.onclick = () => {
      if (isRecording) return;

      isRecording = true;
      shortcutButton.textContent = 'Press keys...';
      shortcutButton.style.backgroundColor = 'var(--brand-experiment)';

      const handleKeyPress = (e) => {
        e.preventDefault();
        e.stopPropagation();

        // Ignore modifier keys themselves
        const modifierKeys = ['ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight'];
        if (modifierKeys.includes(e.code)) {
          return; // Don't capture modifier keys, wait for actual key
        }

        const safeFKeys = ['F2', 'F4', 'F8', 'F9'];
        const isSafeFKey = safeFKeys.includes(e.code);

        // Check if modifiers are used
        const hasModifiers = e.ctrlKey || e.altKey || e.shiftKey;

        // If not a safe F key, require at least 1 modifier
        if (!isSafeFKey && !hasModifiers) {
          BdApi.showToast('Regular keys require modifiers (Ctrl, Alt, or Shift)', { type: 'error' });
          shortcutButton.textContent = formatKeybind(this.settingsShortcut);
          shortcutButton.style.backgroundColor = 'var(--background-secondary-alt)';
          isRecording = false;
          window.removeEventListener('keydown', handleKeyPress, true);
          return;
        }

        // Store the shortcut with modifiers
        this.settingsShortcut = {
          key: e.code,
          ctrl: e.ctrlKey,
          alt: e.altKey,
          shift: e.shiftKey
        };
        BdApi.Data.save('FeckOff', 'settingsShortcut', this.settingsShortcut);

        shortcutButton.textContent = formatKeybind(this.settingsShortcut);
        shortcutButton.style.backgroundColor = 'var(--background-secondary-alt)';
        isRecording = false;

        BdApi.showToast(`Settings shortcut updated to ${formatKeybind(this.settingsShortcut)}`, { type: 'success' });
        window.removeEventListener('keydown', handleKeyPress, true);
      };

      window.addEventListener('keydown', handleKeyPress, true);

      // Timeout after 5 seconds
      setTimeout(() => {
        if (isRecording) {
          shortcutButton.textContent = formatKeybind(this.settingsShortcut);
          shortcutButton.style.backgroundColor = 'var(--background-secondary-alt)';
          isRecording = false;
          window.removeEventListener('keydown', handleKeyPress, true);
        }
      }, 5000);
    };

    settingsShortcutContainer.appendChild(shortcutButton);

    const shortcutHint = document.createElement('p');
    shortcutHint.textContent = 'Click to set a new shortcut. Must use Ctrl+Alt+key, Alt+Shift+key or Shift+Ctrl+key, or F2/F4/F8/F9 alone.';
    shortcutHint.style.marginTop = '8px';
    shortcutHint.style.color = 'var(--text-muted)';
    shortcutHint.style.fontSize = '12px';
    settingsShortcutContainer.appendChild(shortcutHint);

    shortcutSection.appendChild(settingsShortcutContainer);
    panel.appendChild(shortcutSection);

    return panel;
  }
};
