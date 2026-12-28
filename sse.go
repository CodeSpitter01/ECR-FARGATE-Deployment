package main

import "io"

// writeSSEData writes an already JSON-encoded payload as one Server-Sent Event.
func writeSSEData(w io.Writer, data []byte) error {
	frame := make([]byte, 0, len(data)+8)
	frame = append(frame, "data: "...)
	frame = append(frame, data...)
	frame = append(frame, '\n', '\n')
	_, err := w.Write(frame)
	return err
}
