package dev.kokizzu.headrushprime.remote

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class PrimeWebRemoteTest {
    @Test
    fun `accepts device local host and private addresses`() {
        assertEquals("headrushprime.local", PrimeWebRemote.normalizedHost("headrushprime.local"))
        assertEquals("headrushflexprime.local", PrimeWebRemote.normalizedHost("headrushflexprime.local"))
        assertEquals("192.168.1.20", PrimeWebRemote.normalizedHost("http://192.168.1.20/"))
        assertEquals("10.0.0.5", PrimeWebRemote.normalizedHost("10.0.0.5"))
    }

    @Test
    fun `uses the verified Prime IP when Android cannot resolve its mdns hostname`() {
        assertEquals(listOf("headrushprime.local", "192.168.1.202"), PrimeWebRemote.connectionCandidates("headrushprime.local"))
        assertEquals(listOf("192.168.1.20"), PrimeWebRemote.connectionCandidates("192.168.1.20"))
    }

    @Test
    fun `rejects public addresses and URL paths`() {
        assertThrows(IllegalArgumentException::class.java) { PrimeWebRemote.normalizedHost("8.8.8.8") }
        assertThrows(IllegalArgumentException::class.java) { PrimeWebRemote.normalizedHost("192.168.1.20/admin") }
    }
}
