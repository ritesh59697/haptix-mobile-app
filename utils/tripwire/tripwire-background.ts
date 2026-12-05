/**
 * Background checks for Tripwire. Imported once from app/_layout.tsx so the task
 * is defined before the OS wakes the JS runtime for it.
 *
 * Android runs this through WorkManager, which holds periodic work to a 15 minute
 * floor and may defer it further in Doze. The open Tripwire screen polls on its own
 * shorter interval, so the background path is the "phone in pocket" safety net.
 */
import * as BackgroundTask from 'expo-background-task'
import * as Notifications from 'expo-notifications'
import * as TaskManager from 'expo-task-manager'
import { TripwireConfig } from '@/constants/tripwire-config'
import { loadTripwires, runTripwireCheck } from './tripwire-store'

export const TRIPWIRE_TASK = 'haptix-tripwire-check'

TaskManager.defineTask(TRIPWIRE_TASK, async () => {
  try {
    await runTripwireCheck()
    return BackgroundTask.BackgroundTaskResult.Success
  } catch {
    return BackgroundTask.BackgroundTaskResult.Failed
  }
})

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldPlaySound: true,
    shouldSetBadge: false,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
})

/** Register the periodic task when there is something armed; unregister otherwise. */
export async function syncBackgroundTask() {
  try {
    const status = await BackgroundTask.getStatusAsync()
    if (status !== BackgroundTask.BackgroundTaskStatus.Available) return false
    const anyArmed = (await loadTripwires()).some((t) => t.status === 'armed')
    const registered = await TaskManager.isTaskRegisteredAsync(TRIPWIRE_TASK)
    if (anyArmed && !registered) {
      await BackgroundTask.registerTaskAsync(TRIPWIRE_TASK, {
        minimumInterval: TripwireConfig.backgroundIntervalMinutes,
      })
    } else if (!anyArmed && registered) {
      await BackgroundTask.unregisterTaskAsync(TRIPWIRE_TASK)
    }
    return true
  } catch {
    return false
  }
}
