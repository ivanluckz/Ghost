package dev.blaise.leonis.model

import kotlinx.serialization.Serializable

/** Who authored a message in a conversation. */
@Serializable
enum class Role { SYSTEM, USER, ASSISTANT, TOOL }

/**
 * A single conversation turn. Kept deliberately minimal for Phase A;
 * tool-call fields arrive in Phase B alongside the router.
 */
@Serializable
data class Message(
    val role: Role,
    val content: String,
)
