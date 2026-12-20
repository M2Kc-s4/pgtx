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

type BenchUser struct {
	ID      int32  `json:"id"      db:"id"`
	Name    string `json:"name"    db:"name"`
	Balance int32  `json:"balance" db:"balance"`
}

type SimpleResult struct {
	Res int32 `json:"res" db:"res"`
}

var pool *pgxpool.Pool

func getEnv(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func queryUsers(sql string) ([]BenchUser, error) {
	rows, err := pool.Query(context.Background(), sql, int32(0))
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	return pgx.CollectRows(rows, pgx.RowToStructByName[BenchUser])
}

func querySimple(sql string) ([]SimpleResult, error) {
	rows, err := pool.Query(context.Background(), sql, int32(0))
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	return pgx.CollectRows(rows, pgx.RowToStructByName[SimpleResult])
}

func writeJSON(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(data)
}

func handleUsers(sql string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		res, err := queryUsers(sql)
		if err != nil {
			writeJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, 200, res)
	}
}

func handleSimple(sql string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		res, err := querySimple(sql)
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

	for i := 0; i < 20; i++ {
		for _, sql := range []string{sqlSimple, sqlUsers10, sqlUsers100} {
			if _, err := pool.Query(context.Background(), sql, int32(0)); err != nil {
				log.Fatalf("warmup %s: %v", sql, err)
			}
		}
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("ok")) })
	mux.HandleFunc("/pgx/simple", handleSimple(sqlSimple))
	mux.HandleFunc("/pgx/users10", handleUsers(sqlUsers10))
	mux.HandleFunc("/pgx/users100", handleUsers(sqlUsers100))

	log.Printf("go bench server on http://localhost:%d", 3001)
	log.Fatal(http.ListenAndServe(":"+"3001", mux))
}
