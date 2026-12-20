package main

import (
	"context"
	"encoding/json"
	"log"
	"net/http"
	"os"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	sqlSimple   = "SELECT $1::int AS res"
	sqlUsers10  = "SELECT id, name, balance FROM bench_users WHERE id > $1 ORDER BY id LIMIT 10"
	sqlUsers100 = "SELECT id, name, balance FROM bench_users WHERE id > $1 ORDER BY id LIMIT 100"
)

var pool *pgxpool.Pool

func getEnv(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func query(sql string) ([]map[string]any, error) {
	rows, err := pool.Query(context.Background(), sql, int32(0))
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	fields := rows.FieldDescriptions()
	results := make([]map[string]any, 0, 16)
	for rows.Next() {
		vals, err := rows.Values()
		if err != nil {
			return nil, err
		}
		row := make(map[string]any, len(fields))
		for i, f := range fields {
			row[f.Name] = vals[i]
		}
		results = append(results, row)
	}
	return results, rows.Err()
}

func writeJSON(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(data)
}

func handle(sql string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		res, err := query(sql)
		if err != nil {
			writeJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, 200, res)
	}
}

func main() {
	host := getEnv("PGHOST", "localhost")
	port := getEnv("PGPORT", "5432")
	user := getEnv("PGUSER", "postgres")
	password := getEnv("PGPASSWORD", "postgres")
	database := getEnv("PGDATABASE", "postgres")

	connStr := "postgres://" + user + ":" + password + "@" + host + ":" + port + "/" + database + "?sslmode=disable"
	cfg, err := pgxpool.ParseConfig(connStr)
	if err != nil {
		log.Fatalf("pgxpool config: %v", err)
	}
	cfg.MaxConns = 20
	cfg.MinConns = 20
	cfg.ConnConfig.DefaultQueryExecMode = pgx.QueryExecModeCacheStatement

	pool, err = pgxpool.NewWithConfig(context.Background(), cfg)
	if err != nil {
		log.Fatalf("pgxpool connect: %v", err)
	}
	defer pool.Close()

	mux := http.NewServeMux()
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("ok")) })
	mux.HandleFunc("/pgx/simple", handle(sqlSimple))
	mux.HandleFunc("/pgx/users10", handle(sqlUsers10))
	mux.HandleFunc("/pgx/users100", handle(sqlUsers100))

	p := getEnv("GO_BENCH_PORT", "3001")
	log.Printf("go bench server on http://localhost:%s", p)
	log.Fatal(http.ListenAndServe(":"+p, mux))
}
