package main

import (
	"fmt"
	"testing"
)

func TestLaunch(t *testing.T) {
	for _, bad := range []string{"http://otherhost:4321", "http://127.0.0.1:1234/path", "http://127.0.0.1:0", "http://127.0.0.1:99999"} {
		if validURL(bad) {
			t.Fatal(bad)
		}
	}
	addr, err := launch()
	if err != nil {
		t.Fatal(err)
	}
	fmt.Println("TEST_URL", addr)
}
