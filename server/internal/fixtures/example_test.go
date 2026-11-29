package fixtures

import (
	"encoding/csv"
	"os"
	"slices"
	"testing"
)

func TestExampleCSV(t *testing.T) {
	const path = "../../../shared/examples/quoll-example.csv"
	file, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()

	reader := csv.NewReader(file)
	header, err := reader.Read()
	if err != nil {
		t.Fatalf("read example CSV header: %v", err)
	}
	wantHeader := []string{
		"id", "type", "question", "option_a", "option_b", "option_c", "option_d",
		"option_e", "option_f", "correct", "back", "explanation", "image_url", "tags", "match",
	}
	if !slices.Equal(header, wantHeader) {
		t.Fatalf("example CSV header = %q, want %q", header, wantHeader)
	}

	// The reader uses the header width to check every subsequent record.
	rows, err := reader.ReadAll()
	if err != nil {
		t.Fatalf("read example CSV rows: %v", err)
	}
	if len(rows) == 0 {
		t.Fatal("example CSV contains no items")
	}
}
