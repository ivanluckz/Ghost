package dev.blaise.leonis.remote

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context

/**
 * The 15-min periodic poll (framework JobScheduler, network required, persisted across reboots):
 * `GET /{topic}/json?poll=1&since=<id>`, then the engine decrypts and posts notifications.
 * Skipped while a stream is already open.
 */
class PollJobService : JobService() {
    override fun onStartJob(params: JobParameters): Boolean {
        val hub = RemoteHub.init(this)
        if (hub.state.value.phase != Phase.PAIRED) return false
        hub.pollOnce { jobFinished(params, false) }
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean = true

    companion object {
        private const val JOB_ID = 4201

        fun schedule(context: Context) {
            val js = context.getSystemService(JobScheduler::class.java)
            if (js.getPendingJob(JOB_ID) != null) return
            val job = JobInfo.Builder(JOB_ID, ComponentName(context, PollJobService::class.java))
                .setPeriodic(15 * 60_000L)
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setPersisted(true)
                .build()
            js.schedule(job)
        }

        fun cancel(context: Context) {
            context.getSystemService(JobScheduler::class.java).cancel(JOB_ID)
        }
    }
}
